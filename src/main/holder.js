'use strict';
/*
 * Queue holder: browsers whose waiting-room page has been passed the captcha by the person are taken out of their
 * window and kept running in the background, with no window, toolbar or tabs of their own. The page itself is
 * never reloaded, so it keeps its place in the queue. Clicking it on the board brings it back into a real browser.
 *
 * Batches: open a few browsers on the link, the person solves what each one asks, presses Done, those are held and
 * the next few open, until the number asked for is reached.
 *
 * Nothing on the pages is clicked, filled in or sent. The only thing read is their visible text (see ./queue.js).
 */
const { EventEmitter } = require('node:events');
const { isWatched, readQueue, READ_PAGE } = require('./queue');
const { layout } = require('./layout');
const { resolveLink } = require('./url');
const { isAllowedFromPage } = require('./browser/window');

const READ_MS = 3000;
const QUEUE_WORLD = 1078;
const OPEN_TIMEOUT_MS = 20_000;
const MAX_BATCH = 12;
const AUTO_MS = 1000;
// A held page this far back is left to Chromium's background timer limits, which saves CPU. It runs at full speed
// again once it gets close, so the moment it is let in is not missed.
const CLOSE_PROGRESS = 70;
const CLOSE_MINUTES = 30;
// Almost through: worth a heads-up sound, once per queue.
const NEAR_PROGRESS = 90;
const NEAR_MINUTES = 5;

const alive = (wc) => Boolean(wc) && !wc.isDestroyed();
const hostOf = (url) => { try { return new URL(url).host; } catch { return ''; } };

class QueueHolder extends EventEmitter {
  constructor({ store, manager, screen }) {
    super();
    this.store = store;
    this.manager = manager;
    this.screen = screen;
    this.held = new Map(); // profileId -> entry
    this.run = null;       // the batch run, see start()
    this.timer = setInterval(() => this.readAll(), READ_MS);
    this.timer.unref?.();
    this.autoTimer = setInterval(() => this.autoHold(), AUTO_MS);
    this.autoTimer.unref?.();
    manager.batch = {
      info: (id) => this.batchInfo(id),
      done: () => { this.done().catch((e) => console.error('Batch done failed:', e)); },
      hold: (id, tab) => this.holdNow(id, tab),
    };
  }

  /* ---------- holding ---------- */

  isHeld(id) { return this.held.has(id); }
  ids() { return [...this.held.keys()]; }
  get count() { return this.held.size; }

  /** Takes the profile's page out of its browser and keeps it running. False when it is not open. */
  hold(id, tab = null) {
    if (this.held.has(id) || !this.manager.isOpen(id)) return false;
    const page = this.manager.detach(id, tab);
    if (!page || !alive(page.wc)) return false;
    const { wc } = page;
    const url = wc.getURL();
    const entry = {
      id, view: page.view, wc, favicon: page.favicon, heldAt: Date.now(), url, title: wc.getTitle(),
      startHost: hostOf(url), queue: null, turn: false, near: false, crashed: false, reading: false, slow: false, listeners: [],
    };
    const on = (event, fn) => {
      const listener = (...args) => { if (this.held.get(id) === entry) fn(...args); };
      wc.on(event, listener);
      entry.listeners.push([event, listener]);
    };
    // No window to show anything in: pop-ups and downloads are refused, and the page may not go anywhere a page could not.
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    on('will-navigate', (details) => { if (!isAllowedFromPage(details.url, wc.getURL())) details.preventDefault(); });
    on('did-navigate', (_e, next) => { entry.url = next; this.check(entry); });
    on('did-navigate-in-page', (_e, next) => { entry.url = next; });
    on('page-title-updated', () => { entry.title = wc.getTitle(); this.emit('change'); });
    on('render-process-gone', (_e, { reason }) => { if (reason !== 'clean-exit') { entry.crashed = true; this.emit('change'); } });
    on('destroyed', () => { this.held.delete(id); this.emit('change'); });
    // Full speed in the background, so a turn is noticed straight away. Hidden pages draw nothing, so this costs little.
    wc.setBackgroundThrottling(false);
    wc.setAudioMuted(true);
    this.held.set(id, entry);
    this.read(entry);
    this.emit('change');
    return true;
  }

  /** Minutes in a wait as a waiting room words it, or null. */
  static minutes(text) {
    if (typeof text !== 'string') return null;
    if (/less than a minute/i.test(text)) return 0;
    if (/more than an hour/i.test(text)) return 90;
    const h = /(\d+)\s*hours?/i.exec(text);
    const m = /(\d+)\s*min/i.exec(text);
    return h || m ? Number(h?.[1] ?? 0) * 60 + Number(m?.[1] ?? 0) : null;
  }

  /** Close to the front: 90% along the waiting room's bar, or 5 minutes or less to go. */
  static near(queue) {
    if (queue?.kind !== 'wait') return false;
    if (Number.isFinite(queue.progress) && queue.progress >= NEAR_PROGRESS) return true;
    const minutes = QueueHolder.minutes(queue.text);
    return minutes !== null && minutes <= NEAR_MINUTES;
  }

  /** Far back in a line: no hurry, so the page may run slower. */
  static farBack(queue) {
    if (queue?.kind !== 'wait') return false;
    if (Number.isFinite(queue.progress)) return queue.progress < CLOSE_PROGRESS;
    const minutes = QueueHolder.minutes(queue.text);
    return minutes !== null && minutes > CLOSE_MINUTES;
  }

  pace(entry) {
    const slow = !entry.turn && !entry.crashed && QueueHolder.farBack(entry.queue);
    if (slow === entry.slow || !alive(entry.wc)) return;
    entry.slow = slow;
    entry.wc.setBackgroundThrottling(slow);
  }

  check(entry) {
    // Leaving the waiting room for the store means the queue let this one in.
    const turn = entry.queue?.kind === 'turn' || (Boolean(entry.startHost) && hostOf(entry.url) !== entry.startHost);
    if (turn && !entry.turn) this.emit('turn', entry.id);
    entry.turn = turn;
    if (!turn && !entry.near && QueueHolder.near(entry.queue)) {
      entry.near = true;
      this.emit('near', entry.id);
    }
    this.pace(entry);
    this.emit('change');
  }

  readAll() { for (const entry of this.held.values()) this.read(entry); }

  read(entry) {
    if (entry.reading || entry.crashed || !alive(entry.wc)) return;
    // Like the browsers' tiles, only store waiting rooms are read.
    if (!isWatched(entry.url)) {
      if (entry.queue) { entry.queue = null; this.check(entry); }
      return;
    }
    entry.reading = true;
    entry.wc.executeJavaScriptInIsolatedWorld(QUEUE_WORLD, [{ code: READ_PAGE }])
      .then((result) => readQueue(result), () => null)
      .then((found) => {
        entry.reading = false;
        if (this.held.get(entry.id) !== entry) return;
        const queue = found?.kind === 'early' && found.seconds !== null
          ? { kind: 'early', endsAt: Date.now() + found.seconds * 1000, starts: found.starts }
          : found;
        // An early countdown moves every second; only a jump of more than a few seconds is news.
        const same = JSON.stringify(queue) === JSON.stringify(entry.queue)
          || (queue?.kind === 'early' && entry.queue?.kind === 'early' && Math.abs(queue.endsAt - entry.queue.endsAt) < 5000);
        if (same) return;
        entry.queue = queue;
        this.check(entry);
      });
  }

  status(id) {
    const entry = this.held.get(id);
    if (!entry) return null;
    return {
      status: 'held', title: entry.title, tabs: 1, loading: false, url: entry.url,
      queue: entry.queue, heldAt: entry.heldAt, turn: entry.turn, near: entry.near, crashed: entry.crashed, slow: entry.slow,
    };
  }

  release(entry) {
    for (const [event, listener] of entry.listeners) if (alive(entry.wc)) entry.wc.removeListener(event, listener);
    this.held.delete(entry.id);
  }

  /** Puts a held page back in a real browser window of its own, as it is. */
  async show(id) {
    const entry = this.held.get(id);
    if (!entry) throw new Error('That queue is no longer held.');
    const profile = this.store.profiles.find((p) => p.id === id);
    if (!profile) throw new Error('That browser no longer exists.');
    if (!alive(entry.wc)) { this.release(entry); this.emit('change'); throw new Error('That queue page has gone. Open the browser again.'); }
    this.release(entry);
    const { x, y, width, height } = this.workArea(this.store.settings.displayId);
    const w = Math.min(1200, width);
    const h = Math.min(860, height);
    const bounds = { x: x + Math.round((width - w) / 2), y: y + Math.round((height - h) / 3), width: w, height: h };
    try {
      await this.manager.open({ profile, page: { view: entry.view, wc: entry.wc, favicon: entry.favicon }, bounds });
      this.manager.focus(id);
    } catch (error) {
      if (alive(entry.wc)) entry.wc.close();
      throw error;
    } finally {
      this.emit('change');
    }
  }

  /** Ends a held page. Its place in the queue is lost unless the link was kept. */
  drop(id) {
    const entry = this.held.get(id);
    if (!entry) return;
    this.release(entry);
    if (alive(entry.wc)) entry.wc.close();
    this.emit('change');
  }

  dropAll() { for (const id of this.ids()) this.drop(id); }

  linkOf(id) { return this.held.get(id)?.url ?? null; }

  /* ---------- batches ---------- */

  get batchState() {
    const run = this.run;
    if (!run) return null;
    return {
      active: !run.finished, total: run.total, size: run.size, auto: run.auto, url: run.url, opening: run.opening,
      held: run.heldIds.filter((id) => this.held.has(id)).length, current: [...run.current], toGo: run.queue.length,
      unsolved: run.current.filter((id) => this.onCheck(id)).length,
    };
  }

  batchInfo(id) {
    const run = this.run;
    if (!run || run.finished || !run.current.includes(id) || !this.manager.isOpen(id)) return null;
    return { held: run.heldIds.length, total: run.total, size: run.current.length, auto: run.auto };
  }

  /**
   * Keeps `size` browsers on screen until `total` have been held. With `auto`, a browser is held by itself as soon as
   * its page is in line (past the robot check, which the person answers), and a new one opens in its place.
   */
  async start({ url, total, size, displayId, auto = true, onShown = null }) {
    if (this.run && !this.run.finished) throw new Error('A batch is already running. Stop it first.');
    const link = resolveLink(url ?? this.store.settings.url);
    if (!link) throw new Error('Type a link first.');
    size = Math.max(1, Math.min(MAX_BATCH, size));
    // Browsers that already hold a queue keep it; the batch uses others.
    const wanted = Math.min(100, total + this.held.size);
    const profiles = this.store.ensureRunnable(wanted).filter((p) => !this.held.has(p.id)).slice(0, total);
    if (!profiles.length) throw new Error('Every browser already holds a queue. Drop some first.');
    if (displayId !== undefined) this.store.updateSettings({ displayId });
    this.run = {
      url: link, total: profiles.length, size, auto: auto !== false, displayId: displayId ?? this.store.settings.displayId,
      queue: profiles.map((p) => p.id), current: [], slotOf: new Map(), heldIds: [],
      opening: false, refilling: null, finished: false, stopped: false, onShown,
    };
    await this.refill();
  }

  /** True while the profile's open page still shows the waiting room's robot check. */
  onCheck(id) { return this.manager.isOpen(id) && this.manager.status(id)?.queue?.kind === 'check'; }

  /** Opens browsers into the free places on screen until there are `size` of them, or none are left to open. */
  refill() {
    const run = this.run;
    if (!run || run.finished) return Promise.resolve();
    run.refilling ??= this.fill(run).finally(() => { run.refilling = null; });
    return run.refilling;
  }

  async fill(run) {
    run.opening = true;
    this.emit('change');
    const { delayMs } = this.store.settings;
    let first = true;
    while (!run.stopped && run.current.length < run.size && run.queue.length) {
      if (!first && delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      first = false;
      const id = run.queue.shift();
      const profile = this.store.profiles.find((p) => p.id === id);
      if (!profile || this.held.has(id)) continue;
      const used = new Set(run.current.map((other) => run.slotOf.get(other)));
      const index = [...Array(run.size).keys()].find((i) => !used.has(i)) ?? 0;
      const slot = layout('grid', run.size, this.workArea(run.displayId))[index];
      run.slotOf.set(id, index);
      run.current.push(id);
      this.emit('change');
      const link = resolveLink(profile.link || run.url);
      try {
        if (this.manager.isOpen(id)) {
          this.manager.navigate(id, link);
          this.manager.place(id, slot);
        } else {
          const { maximized, ...bounds } = slot;
          await withTimeout(this.manager.open({ profile, tabs: [link], bounds, maximized }));
        }
      } catch (error) {
        console.error(`Batch could not open ${id}:`, error);
      }
      // The new window comes to the front, unless the person is busy in another window of the batch.
      if (this.manager.isOpen(id) && !run.current.some((other) => other !== id && this.manager.isFocused(other))) {
        this.manager.bringToFront(id);
        if (run.onShown) { const shown = run.onShown; run.onShown = null; shown(); }
      }
      this.manager.refreshBatch();
    }
    run.opening = false;
    if (!run.current.length && (run.stopped || !run.queue.length)) this.finish();
    else { this.emit('change'); this.manager.refreshBatch(); }
  }

  /** The Hold button on a tab: that page is held, and if it was part of a batch run the next browser opens. */
  holdNow(id, tab) {
    const run = this.run;
    if (run && !run.finished && run.current.includes(id)) {
      if (this.hold(id, tab)) {
        run.current = run.current.filter((other) => other !== id);
        run.heldIds.push(id);
        this.emit('change');
        this.refill();
      }
      return;
    }
    this.hold(id, tab);
  }

  /** Takes a browser of the run off the screen into the holder. */
  holdFromRun(run, id) {
    if (!this.hold(id)) return false;
    run.current = run.current.filter((other) => other !== id);
    run.heldIds.push(id);
    return true;
  }

  /** Holds every browser of the run whose page is in line now, and opens the next ones in their place. */
  autoHold() {
    const run = this.run;
    if (!run || run.finished || !run.auto) return;
    // Closed by the person: their place goes to the next browser.
    const gone = run.current.filter((id) => !this.manager.isOpen(id) && !run.refilling);
    if (gone.length) run.current = run.current.filter((id) => !gone.includes(id));
    const ready = run.current.filter((id) => this.manager.isOpen(id) && ['wait', 'early'].includes(this.manager.status(id)?.queue?.kind));
    let moved = gone.length > 0;
    for (const id of ready) if (this.holdFromRun(run, id)) moved = true;
    if (!moved) return;
    this.emit('change');
    this.refill();
  }

  /** The person says the windows on screen are solved: hold all of them that are past the robot check. */
  async done() {
    const run = this.run;
    if (!run || run.finished) return;
    // A page still on the robot check has no place in line yet, so holding it would hold nothing. It stays open.
    for (const id of [...run.current]) if (this.manager.isOpen(id) && !this.onCheck(id)) this.holdFromRun(run, id);
    this.emit('change');
    await this.refill();
    if (!run.current.length && !run.queue.length) this.finish();
  }

  /** Nothing new opens. The browsers on screen stay open, and nothing held is touched. */
  stop() {
    const run = this.run;
    if (!run || run.finished) return;
    run.stopped = true;
    run.queue = [];
    this.finish();
  }

  finish() {
    const run = this.run;
    if (!run || run.finished) return;
    run.finished = true;
    run.current = [];
    this.emit('change');
    this.emit('finished');
    this.manager.refreshBatch();
  }

  clearRun() { if (this.run?.finished) { this.run = null; this.emit('change'); } }

  workArea(displayId) {
    const display = this.screen.getAllDisplays().find((d) => d.id === displayId) ?? this.screen.getPrimaryDisplay();
    return display.workArea;
  }
}

function withTimeout(promise) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The browser took too long to open.')), OPEN_TIMEOUT_MS); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

module.exports = { QueueHolder };

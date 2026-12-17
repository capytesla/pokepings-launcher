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
    manager.batch = { info: (id) => this.batchInfo(id), done: () => { this.done().catch((e) => console.error('Batch done failed:', e)); } };
  }

  /* ---------- holding ---------- */

  isHeld(id) { return this.held.has(id); }
  ids() { return [...this.held.keys()]; }
  get count() { return this.held.size; }

  /** Takes the profile's page out of its browser and keeps it running. False when it is not open. */
  hold(id) {
    if (this.held.has(id) || !this.manager.isOpen(id)) return false;
    const page = this.manager.detach(id);
    if (!page || !alive(page.wc)) return false;
    const { wc } = page;
    const url = wc.getURL();
    const entry = {
      id, view: page.view, wc, favicon: page.favicon, heldAt: Date.now(), url, title: wc.getTitle(),
      startHost: hostOf(url), queue: null, turn: false, crashed: false, reading: false, listeners: [],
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

  check(entry) {
    // Leaving the waiting room for the store means the queue let this one in.
    const turn = entry.queue?.kind === 'turn' || (Boolean(entry.startHost) && hostOf(entry.url) !== entry.startHost);
    if (turn && !entry.turn) this.emit('turn', entry.id);
    entry.turn = turn;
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
      queue: entry.queue, heldAt: entry.heldAt, turn: entry.turn, crashed: entry.crashed,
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
      active: !run.finished, total: run.total, size: run.size, batch: run.batch, batches: Math.ceil(run.total / run.size),
      held: run.heldIds.filter((id) => this.held.has(id)).length, current: [...run.current], opening: run.opening, url: run.url,
      unsolved: run.current.filter((id) => this.onCheck(id)).length, carried: run.carried,
    };
  }

  batchInfo(id) {
    const run = this.run;
    if (!run || run.finished || run.opening || !run.current.includes(id)) return null;
    return { batch: run.batch, batches: Math.ceil(run.total / run.size), size: run.current.length };
  }

  /** Opens the first batch. `total` browsers in all, `size` at a time, on `url`. */
  async start({ url, total, size, displayId }) {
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
      url: link, total: profiles.length, size, displayId: displayId ?? this.store.settings.displayId,
      queue: profiles.map((p) => p.id), current: [], heldIds: [], batch: 0, opening: false, finished: false, stopped: false, carried: 0,
    };
    await this.openNext();
  }

  /** True while the profile's open page still shows the waiting room's robot check. */
  onCheck(id) { return this.manager.isOpen(id) && this.manager.status(id)?.queue?.kind === 'check'; }

  /** Browsers still on the robot check stay on screen and count towards the next batch. */
  async openNext(carried = []) {
    const run = this.run;
    const fresh = run.queue.splice(0, Math.max(0, run.size - carried.length));
    const ids = [...carried, ...fresh];
    run.carried = carried.length;
    if (!ids.length) { this.finish(); return; }
    if (fresh.length) run.batch++;
    run.current = ids;
    run.opening = true;
    this.emit('change');
    const slots = layout('grid', ids.length, this.workArea(run.displayId));
    const { delayMs } = this.store.settings;
    for (const [i, id] of ids.entries()) {
      if (run.stopped) break;
      const profile = this.store.profiles.find((p) => p.id === id);
      if (!profile) continue;
      const { maximized, ...bounds } = slots[i];
      try {
        if (carried.includes(id)) {
          if (this.manager.isOpen(id)) this.manager.place(id, slots[i]);
          continue;
        }
        if (this.manager.isOpen(id)) {
          this.manager.navigate(id, resolveLink(profile.link || run.url));
          this.manager.place(id, slots[i]);
        } else {
          await withTimeout(this.manager.open({ profile, tabs: [resolveLink(profile.link || run.url)], bounds, maximized }));
        }
      } catch (error) {
        console.error(`Batch could not open ${id}:`, error);
      }
      if (i < ids.length - 1 && delayMs && !carried.includes(id)) await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    run.opening = false;
    this.emit('change');
    this.manager.refreshBatch();
  }

  /** The person has solved this batch: hold every browser of it that is still open, then open the next. */
  async done() {
    const run = this.run;
    if (!run || run.finished || run.opening) return;
    // A page still on the robot check has no place in line yet, so holding it would hold nothing. It stays open.
    const unsolved = run.current.filter((id) => this.onCheck(id));
    for (const id of run.current) if (!unsolved.includes(id) && this.hold(id)) run.heldIds.push(id);
    run.current = [];
    this.emit('change');
    if (run.stopped) { this.finish(); return; }
    await this.openNext(unsolved);
  }

  /** No more batches open. The batch on screen stays open, and nothing held is touched. */
  stop() {
    const run = this.run;
    if (!run || run.finished) return;
    run.stopped = true;
    run.queue = [];
    if (!run.opening) this.finish();
  }

  finish() {
    const run = this.run;
    if (!run) return;
    run.finished = true;
    run.current = [];
    this.emit('change');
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

'use strict';
const { EventEmitter } = require('node:events');
const { layout, bringOnScreen } = require('./layout');
const { resolveLink } = require('./url');

const OPEN_TIMEOUT_MS = 20_000;

/**
 * Opens browsers one after another. There is at most one run at a time:
 *   the same launch pressed again joins it, a different launch replaces what is left of it, a restore is added to it.
 * launch() and restore() resolve to { opened:[id], failed:[id], cancelled } and only reject on invalid input.
 */
class LaunchController extends EventEmitter {
  constructor({ store, manager, screen }) {
    super();
    this.store = store;
    this.manager = manager;
    this.screen = screen;
    this._run = null; // the current run, or the last one so its numbers stay readable
    this._opening = new Map(); // profileId -> { item, promise }
    manager.on('closed', (id) => this.skip(id));
  }

  get state() {
    const run = this._run;
    return {
      active: Boolean(run && !run.finished),
      done: run?.done ?? 0,
      total: run?.total ?? 0,
      failed: run?.failed ?? 0,
      queued: [...new Set(run?.queue.map((item) => item.profileId))],
      opening: [...this._opening.keys()],
    };
  }

  async launch({ url, count, layout: kind, displayId } = {}) {
    const given = { url: resolveLink(url ?? this.store.settings.url), count, layout: kind, displayId };
    this.store.updateSettings(Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)));
    const { settings } = this.store;
    const key = JSON.stringify([settings.url, settings.count, settings.layout, settings.displayId]);
    if (this._accepting() && this._run.key === key) return this._run.promise;

    const profiles = this.store.ensureRunnable(settings.count);
    const slot = this._slots(settings.layout, settings.displayId, profiles.length);
    const tabbed = settings.layout === 'tabs';
    const items = profiles.map((profile, i) => ({ type: 'launch', profileId: profile.id, url: settings.url, slot: slot(i), tabbed }));
    // Browsers that are already there need no waiting between them.
    const open = new Set(this.manager.openIds());
    items.sort((a, b) => open.has(b.profileId) - open.has(a.profileId));
    return this._start(items, key).promise;
  }

  /** Reopens windows from a session snapshot. A browser that is already open only gets the tabs it is missing. */
  async restore(snapshot) {
    const known = new Set(this.store.profiles.map((p) => p.id));
    const windows = [...new Map((snapshot ?? []).map((w) => [w.profileId, w])).values()].filter((w) => known.has(w.profileId));
    const items = windows.map((w, i) => ({
      type: 'restore', profileId: w.profileId, tabs: w.tabs ?? [], activeTab: w.activeTab ?? 0, slot: () => this._savedPlace(windows, i),
      tabbed: w.tabbed === true,
    }));
    if (this._accepting()) {
      this._run.queue.push(...items);
      this._run.total += items.length;
      this.emit('change');
    } else {
      this._start(items, null);
    }
    const run = this._run;
    await run.promise;
    return summary(items, run.cancelled);
  }

  /** Nothing new opens after this. Resolves once a browser that was already on its way is there. */
  async cancel() {
    const run = this._run;
    if (!run || run.finished) return;
    this._stop(run);
    this.emit('change');
    await run.promise;
  }

  /** Takes one browser out of the queue. True when it was waiting there. */
  skip(profileId) {
    const run = this._run;
    const waiting = run ? run.queue.filter((item) => item.profileId === profileId) : [];
    for (const item of waiting) this._drop(run, item);
    return waiting.length > 0;
  }

  async openOne(profileId) {
    const profile = this._profile(profileId);
    if (!profile) throw new Error('That browser no longer exists.');
    const opening = this._opening.get(profileId);
    if (opening) return opening.promise;
    const run = this._run;
    const queued = run?.queue.find((item) => item.profileId === profileId);
    if (queued) {
      run.queue.splice(run.queue.indexOf(queued), 1);
      const work = this._process(run, queued);
      run.work.add(work);
      await work;
      if (queued.error) throw queued.error;
      return;
    }
    if (this.manager.isOpen(profileId)) {
      this.manager.focus(profileId);
      return;
    }
    const { url, layout: kind, displayId } = this.store.settings;
    // A grid slot would cover a browser that is already there, so a single one is stepped instead.
    const full = kind === 'stack' || kind === 'tabs';
    const position = full ? 0 : this.manager.openIds().length;
    const slot = this._slots(full ? 'stack' : 'cascade', displayId, position + 1)(position);
    await this._open({ type: 'launch', profileId, url, slot, tabbed: kind === 'tabs' });
    this._touch([profileId]);
  }

  /** Places every open browser. Browsers still on their way count too and land in their new place. */
  arrange(kind = this.store.settings.layout, displayId = this.store.settings.displayId) {
    const pending = [...(this._run?.queue ?? []), ...[...this._opening.values()].map(({ item }) => item)];
    const ids = this.store.profiles.map((p) => p.id)
      .filter((id) => this.manager.isOpen(id) || pending.some((item) => item.profileId === id));
    const slot = this._slots(kind, displayId, ids.length);
    for (const item of pending) if (ids.includes(item.profileId)) item.slot = slot(ids.indexOf(item.profileId));
    ids.forEach((id, i) => {
      // One still loading is placed by _open when it arrives; placing it now would show it before its toolbar is ready.
      if (!this.manager.isOpen(id) || this._opening.has(id)) return;
      try {
        this.manager.place(id, slot(i)());
      } catch (error) {
        console.error(`Could not place browser ${id}:`, error);
      }
    });
  }

  _accepting() {
    return Boolean(this._run && !this._run.finished && !this._run.cancelled);
  }

  _start(items, key) {
    const prior = this._run;
    if (prior && !prior.finished) this._stop(prior);
    const run = {
      key, items, queue: [...items], total: items.length, done: 0, failed: 0,
      cancelled: false, finished: false, work: new Set(), wake: null, promise: null,
    };
    this._run = run;
    run.promise = this._drain(run, prior);
    this.emit('change');
    return run;
  }

  _stop(run) {
    run.cancelled = true;
    run.queue.length = 0;
    run.wake?.();
  }

  async _drain(run, prior) {
    // A browser the previous run is still opening must be there first, or it would be opened a second time.
    await prior?.promise;
    let nextStart = 0;
    while (run.queue.length) {
      const item = run.queue[0];
      const profile = this._profile(item.profileId);
      // A browser whose page the queue holder keeps is skipped: a second page would lose track of that queue.
      if (!profile || (item.type === 'launch' && (profile.paused || this.isHeld?.(item.profileId)))) {
        this._drop(run, item);
        continue;
      }
      if (!this.manager.isOpen(item.profileId) && !this._opening.has(item.profileId)) {
        const { delayMs } = this.store.settings;
        // Capped, so a changed system clock cannot stall the launch.
        const wait = Math.min(nextStart - Date.now(), delayMs);
        if (wait > 0) {
          await this._sleep(run, wait);
          nextStart = Math.min(nextStart, Date.now());
          continue;
        }
        nextStart = Date.now() + delayMs;
      }
      run.queue.shift();
      await this._process(run, item);
    }
    await Promise.all(run.work);
    run.finished = true;
    this._touch(run.items.filter((item) => item.outcome === 'opened').map((item) => item.profileId));
    this.emit('change');
    return summary(run.items, run.cancelled);
  }

  _sleep(run, ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      run.wake = () => { clearTimeout(timer); resolve(); };
    }).finally(() => { run.wake = null; });
  }

  _drop(run, item) {
    const index = run.queue.indexOf(item);
    if (index >= 0) run.queue.splice(index, 1);
    item.outcome = 'skipped';
    run.total--;
    this.emit('change');
  }

  async _process(run, item) {
    try {
      // No await unless needed: until _open has run, a second request for this profile would not see the first.
      const busy = this._opening.get(item.profileId);
      if (busy) await busy.promise.catch(() => {});
      if (this.manager.isOpen(item.profileId)) await this._reuse(item);
      else await this._open(item);
      if (this._profile(item.profileId)) {
        item.outcome = 'opened';
        run.done++;
      } else {
        item.outcome = 'skipped';
        run.total--;
      }
    } catch (error) {
      if (run.cancelled || item.outcome === 'skipped' || /closed while opening/i.test(error?.message ?? '')) {
        // Closed by the person (Close all, a tile's close button) while it was opening.
        if (item.outcome !== 'skipped') {
          item.outcome = 'skipped';
          run.total--;
        }
      } else {
        item.outcome = 'failed';
        item.error = error;
        run.failed++;
        console.error(`Could not open browser ${item.profileId}:`, error);
      }
    }
    this.emit('change');
  }

  async _reuse(item) {
    const id = item.profileId;
    if (item.type === 'launch') {
      await this.manager.navigate(id, this._linkFor(item));
    } else {
      const current = this.manager.snapshot().find((w) => w.profileId === id)?.tabs ?? [];
      const missing = item.tabs.filter((url) => !current.includes(url));
      if (missing.length) {
        const { maximized, ...bounds } = item.slot();
        await this.manager.open({ profile: this._profile(id), tabs: missing, activeTab: 0, bounds, maximized, tabbed: item.tabbed });
      }
    }
    this.manager.place(id, item.slot());
  }

  _open(item) {
    const id = item.profileId;
    const promise = this._openWindow(item).finally(() => {
      this._opening.delete(id);
      this.emit('change');
    });
    this._opening.set(id, { item, promise });
    this.emit('change');
    return promise;
  }

  async _openWindow(item) {
    const id = item.profileId;
    const { slot } = item;
    const { maximized, ...bounds } = slot();
    const tabs = item.tabs?.length ? item.tabs : [this._linkFor(item)];
    const opened = Promise.resolve(this.manager.open({
      profile: this._profile(id), tabs, activeTab: item.activeTab ?? 0, bounds, maximized, tabbed: item.tabbed,
    })).then(() => {
      if (!this.manager.isOpen(id)) return;
      if (!this._profile(id)) this.manager.close(id);
      else if (item.slot !== slot) this.manager.place(id, item.slot());
    });
    let timer;
    const late = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('The browser took too long to open.')), OPEN_TIMEOUT_MS);
    });
    await Promise.race([opened, late]).finally(() => clearTimeout(timer));
  }

  _profile(id) {
    return this.store.profiles.find((p) => p.id === id);
  }

  _linkFor(item) {
    return resolveLink(this._profile(item.profileId).link || item.url || this.store.settings.url);
  }

  _touch(ids) {
    const existing = ids.filter((id) => this._profile(id));
    if (existing.length) this.store.touchProfiles([...new Set(existing)]);
  }

  // Slots are worked out when they are used: a monitor can be unplugged while browsers are still opening.
  _slots(kind, displayId, count) {
    return (index) => () => layout(kind, count, this._workArea(displayId))[index];
  }

  _workArea(displayId) {
    const display = this.screen.getAllDisplays().find((d) => d.id === displayId) ?? this.screen.getPrimaryDisplay();
    return display.workArea;
  }

  _savedPlace(windows, index) {
    const { bounds, maximized = false } = windows[index];
    const main = this._workArea(null);
    if (!bounds) return { ...layout('cascade', index + 1, main)[index], maximized };
    const placed = windows.filter((w) => w.bounds);
    const areas = this.screen.getAllDisplays().map((d) => d.workArea);
    return { ...bringOnScreen(placed.map((w) => w.bounds), areas, main)[placed.indexOf(windows[index])], maximized };
  }
}

function summary(items, cancelled) {
  const ids = (outcome) => items.filter((item) => item.outcome === outcome).map((item) => item.profileId);
  return { opened: ids('opened'), failed: ids('failed'), cancelled };
}

module.exports = { LaunchController };

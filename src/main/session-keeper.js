'use strict';
const fs = require('node:fs');
const path = require('node:path');

const WRITE_DELAY_MS = 1000;
const CHECK_EVERY_MS = 5000; // moving a window is not necessarily a manager change
const CLOSED_GRACE_MS = 2000;
const MASS_CLOSE_SPACING_MS = 250;
const QUIT_STALLED_MS = 5000;
const CLOSING_ROUND_MS = 60_000;

/**
 * Keeps one file with two separate parts:
 *   windows   what is open in this run
 *   previous  what an earlier run left behind, until the user restores or dismisses it
 * Every write replaces the whole file at once, so neither part can be lost between two writes.
 */
class SessionKeeper {
  constructor({ file, manager, store }) {
    this.file = file;
    this.manager = manager;
    this.store = store;
    this._windows = new Map(); // profileId -> window, as last seen
    this._closed = new Map(); // profileId -> { window, at }, closed moments ago
    const last = readSession(file);
    // The last run restarted to install an update and asked for its browsers back.
    this.reopenRequested = last?.reopen === true;
    this._previous = leftBehind(last, store.settings.restoreOnStart || this.reopenRequested);
    this._reopen = false;
    this._written = null;
    this._timer = null;
    this._restoring = false;
    this._meant = new Set(); // profiles that "Close all" is closing
    this._group = new Map(); // profileId -> the window it closed with, until it is recorded
    this._quitting = false;
    this._started = false;
    this._beforeClosing = null; // the browsers open before the person started closing them, for "reopen on start"
    this._lastCloseAt = 0;
  }

  /** Browsers that are about to be closed on purpose (deleted or wiped), so it is not taken for a crash. */
  expectClose(ids) {
    for (const id of ids) this._meant.add(id);
    this._beforeClosing = null;
  }

  /** { count, at (ms since epoch), windows } or null. Windows of deleted profiles are left out. */
  get previous() {
    if (!this._previous || this._restoring) return null;
    const known = new Set(this.store.profiles.map((p) => p.id));
    const windows = this._previous.windows.filter((w) => known.has(w.profileId));
    return windows.length ? { count: windows.length, at: this._previous.at, windows: structuredClone(windows) } : null;
  }

  start() {
    if (this._started) return;
    this._started = true;
    const { manager } = this;
    manager.on('changed', () => this._onChanged());
    manager.on('closed', (id, info) => this._onClosed(id, info));
    // "Close all" is the one mass close that is meant. Any other may be Windows ending the app (see markClean).
    const closeAll = manager.closeAll.bind(manager);
    manager.closeAll = async (...args) => {
      this._meant = new Set(manager.openIds());
      this._beforeClosing = null;
      try {
        return await closeAll(...args);
      } finally {
        this._save();
      }
    };
    setInterval(() => this._save(), CHECK_EVERY_MS).unref?.();
    this._save();
  }

  /**
   * Call when the app is about to quit, before its windows close. Recording stops here, so windows that close because
   * of the quit stay in the snapshot.
   */
  markClean() {
    if (this._quitting) return;
    this._look();
    this._quitting = true;
    clearTimeout(this._timer);
    this._timer = null;
    // Ending a task can ask every window to close instead of killing the process. That looks like the user closing
    // them all and quitting, except that nobody closes windows this fast.
    // Profiles that shared one window (the Tabs layout) closed with it, so they count as one close.
    const firstOf = new Map();
    for (const { at, group } of this._closed.values()) if (!firstOf.has(group)) firstOf.set(group, at);
    const times = [...firstOf.values()];
    const ended = times.length > 1 &&
      (Math.max(...times) - Math.min(...times)) / (times.length - 1) < MASS_CLOSE_SPACING_MS;
    if (!ended) this._closed.clear();
    // The app only quits once its last window has closed, so for "reopen on start" keep what was open before the
    // person began closing them.
    if (!ended && this.store.settings.restoreOnStart && this._beforeClosing) {
      for (const [id, window] of this._beforeClosing) if (!this._windows.has(id)) this._closed.set(id, { window, at: Date.now() });
    }
    if (!this._write(!ended)) this._write(!ended);
    this._watchQuit();
  }

  /** For a restart into an update: the browsers open now are written to come back on the next start. */
  reopenAfterRestart() { this._reopen = true; }

  discardPrevious() {
    this._previous = null;
    this._write(this._quitting);
  }

  /**
   * Restores the previous windows through restore(windows), normally (w) => launcher.restore(w). They stay on disk until
   * it is done, so a crash halfway loses nothing. What failed or was cancelled can be restored again.
   */
  async restorePrevious(restore) {
    const { previous } = this;
    if (!previous) return null;
    this._restoring = true;
    try {
      const result = await restore(previous.windows);
      if (this._previous) {
        const keep = (id) => (result.cancelled ? !result.opened.includes(id) : result.failed.includes(id));
        const windows = previous.windows.filter((w) => keep(w.profileId));
        this._previous = windows.length ? { at: previous.at, windows } : null;
      }
      return result;
    } finally {
      this._restoring = false;
      this._look();
      this._write(this._quitting);
    }
  }

  _onChanged() {
    if (this._quitting) {
      // A browser opened after the quit began, so the quit did not happen.
      if (this.manager.openIds().some((id) => !this._windows.has(id))) this._resume();
      return;
    }
    // A new browser is written at once: the process can be killed at any moment.
    if (this.manager.openIds().some((id) => !this._windows.has(id))) this._save();
    else this._saveSoon(WRITE_DELAY_MS);
  }

  _onClosed(id, { group } = {}) {
    this._group.set(id, group ?? id);
    if (this._quitting) {
      this._watchQuit();
      return;
    }
    // Closes less than a minute apart belong to one round of closing everything down.
    const now = Date.now();
    if (!this._meant.has(id) && now - this._lastCloseAt > CLOSING_ROUND_MS) this._beforeClosing = new Map(this._windows);
    if (!this._meant.has(id)) this._lastCloseAt = now;
    this._gone(id);
    this._saveSoon(WRITE_DELAY_MS);
  }

  _gone(id) {
    const window = this._windows.get(id);
    this._windows.delete(id);
    const group = this._group.get(id) ?? id;
    this._group.delete(id);
    if (!this._meant.delete(id) && window) this._closed.set(id, { window, at: Date.now(), group });
  }

  // Not restarted by later changes, or a long launch would never be written.
  _saveSoon(delay) {
    this._timer ??= setTimeout(() => {
      this._timer = null;
      this._save();
    }, delay);
  }

  _save() {
    if (this._quitting) return;
    this._look();
    const saved = this._write(false);
    if (!saved || this._closed.size) this._saveSoon(WRITE_DELAY_MS);
  }

  /** Takes in what the manager has open now. */
  _look() {
    let seen;
    try {
      seen = cleanWindows(this.manager.snapshot());
    } catch (error) {
      console.error('Could not read the open browsers:', error);
      return;
    }
    const now = Date.now();
    const open = new Map(seen.map((w) => [w.profileId, w]));
    if (seen.some((w) => !this._windows.has(w.profileId) && !this._closed.has(w.profileId))) this._beforeClosing = null;
    for (const [id, { at }] of this._closed) {
      if (open.has(id) || Math.abs(now - at) >= CLOSED_GRACE_MS) this._closed.delete(id);
    }
    // The app can be told to quit before the manager reports its last window closed.
    for (const id of [...this._windows.keys()]) if (!open.has(id)) this._gone(id);
    this._windows = open;
  }

  _write(clean) {
    const windows = [...this._windows.values(), ...[...this._closed.values()].map(({ window }) => window)];
    const content = { version: 1, clean, windows, previous: this._previous, ...(clean && this._reopen && { reopen: true }) };
    const signature = JSON.stringify(content);
    if (signature === this._written) return true;
    try {
      writeAtomic(this.file, JSON.stringify({ ...content, at: Date.now() }));
      this._written = signature;
      return true;
    } catch (error) {
      console.error('Could not save the session:', error);
      return false;
    }
  }

  _watchQuit() {
    clearTimeout(this._quitTimer);
    this._quitTimer = setTimeout(() => {
      if (this.manager.openIds().length) this._resume();
    }, QUIT_STALLED_MS);
    this._quitTimer.unref?.();
  }

  _resume() {
    clearTimeout(this._quitTimer);
    this._quitting = false;
    this._save();
  }
}

/** What the last run left to restore, together with anything an earlier run left that was never answered. */
function leftBehind(session, restoreOnStart) {
  if (!session) return null;
  const { previous } = session;
  if (!session.windows.length || (session.clean && !restoreOnStart)) return previous;
  if (!previous) return { at: session.at, windows: session.windows };
  const merged = new Map(previous.windows.map((w) => [w.profileId, w]));
  for (const w of session.windows) {
    const older = merged.get(w.profileId)?.tabs ?? [];
    merged.set(w.profileId, { ...w, tabs: [...w.tabs, ...older.filter((url) => !w.tabs.includes(url))] });
  }
  return { at: session.at, windows: [...merged.values()] };
}

function readSession(file) {
  let text;
  for (let attempt = 0; text === undefined; attempt++) {
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      // Virus scanners can hold a file for a moment.
      if (attempt === 5) {
        console.error('Could not read the last session:', error);
        return null;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
  try {
    const data = JSON.parse(text);
    const at = Number.isFinite(data.at) ? data.at : Date.now();
    const waiting = cleanWindows(data.previous?.windows);
    return {
      clean: data.clean === true,
      reopen: data.reopen === true,
      at,
      windows: cleanWindows(data.windows),
      previous: waiting.length ? { at: Number.isFinite(data.previous.at) ? data.previous.at : at, windows: waiting } : null,
    };
  } catch (error) {
    console.error('The last session file is damaged:', error);
    return null;
  }
}

function cleanWindows(list) {
  const windows = new Map();
  for (const w of Array.isArray(list) ? list : []) {
    if (typeof w?.profileId !== 'string') continue;
    const tabs = Array.isArray(w.tabs) ? w.tabs : [];
    const usable = (url) => typeof url === 'string' && url !== '';
    const before = tabs.slice(0, Math.max(0, w.activeTab)).filter(usable).length;
    const kept = tabs.filter(usable);
    const { x, y, width, height } = w.bounds ?? {};
    windows.set(w.profileId, {
      profileId: w.profileId,
      tabs: kept,
      activeTab: Math.max(0, Math.min(before, kept.length - 1)),
      bounds: [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0 ? { x, y, width, height } : null,
      maximized: w.maximized === true,
      ...(w.tabbed === true && { tabbed: true }),
    });
  }
  return [...windows.values()];
}

function writeAtomic(file, text) {
  const temporary = `${file}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const handle = fs.openSync(temporary, 'w');
  try {
    fs.writeFileSync(handle, text);
    fs.fsyncSync(handle); // without it a power cut can leave an empty file behind the rename
  } finally {
    fs.closeSync(handle);
  }
  // A virus scanner can hold the file for a moment.
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(temporary, file);
      return;
    } catch (error) {
      if (attempt >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25 * (attempt + 1));
    }
  }
}

module.exports = { SessionKeeper };

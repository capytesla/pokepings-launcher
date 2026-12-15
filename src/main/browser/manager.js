'use strict';
const { EventEmitter } = require('node:events');
const { Menu, screen, session } = require('electron');
const { BrowserWindowView, isAllowedUrl } = require('./window');

const CHANGE_INTERVAL_MS = 100;

/** All open browsers, at most one window per profile. */
class BrowserManager extends EventEmitter {
  constructor({ store, prepareSession, onOpenLauncher }) {
    super();
    this.store = store;
    this.prepareSession = prepareSession;
    this.onOpenLauncher = onOpenLauncher;
    this.windows = new Map();       // profileId -> window, in the order they were opened
    this.stacking = [];             // profileIds, the most recently focused last
    this.opening = new Map();       // profileId -> promise of create()
    this.sessions = new Map();      // profileId -> promise of a prepared session; preparing twice would throw
    this.dirty = new Set();
    this.changeTimer = null;
    // Electron's default menu would add its own Ctrl+R, Ctrl+W and zoom keys on top of ours.
    Menu.setApplicationMenu(null);
  }

  async open({ profile, tabs = [], activeTab = 0, bounds, maximized = false }) {
    const { id } = profile;
    while (this.opening.has(id)) await this.opening.get(id).catch(() => {});
    const existing = this.windows.get(id);
    if (existing) {
      const added = tabs.map((url) => existing.newTab(url, { select: false }));
      if (added.length) existing.selectTab(added[activeTab] ?? added[0]);
      existing.focus();
      return;
    }
    const opening = this.create({ profile, tabs, activeTab, bounds, maximized }).finally(() => this.opening.delete(id));
    this.opening.set(id, opening);
    await opening;
  }

  async create({ profile, tabs, activeTab, bounds, maximized }) {
    const { id } = profile;
    const ses = await this.sessionFor(profile);
    const view = new BrowserWindowView({
      profile, session: ses, store: this.store, bounds: bounds ?? this.defaultBounds(), maximized, onOpenLauncher: this.onOpenLauncher,
    });
    this.windows.set(id, view);
    this.stacking.push(id);
    view.on('changed', () => this.changed(id));
    view.on('focused', () => {
      this.stacking = [...this.stacking.filter((other) => other !== id), id];
      this.changed(id);
    });
    view.on('closed', () => {
      this.windows.delete(id);
      this.stacking = this.stacking.filter((other) => other !== id);
      this.dirty.delete(id);
      this.emit('closed', id);
    });
    try { await view.open(tabs, activeTab); } catch (e) { view.close(); throw e; }
  }

  sessionFor(profile) {
    const { id } = profile;
    if (!this.sessions.has(id)) {
      const prepare = async () => {
        const ses = session.fromPartition(`persist:pp-${id}`);
        await this.prepareSession?.(ses, profile);
        ses.on('will-download', (_e, _item, wc) => this.windows.get(id)?.onDownload(wc));
        return ses;
      };
      this.sessions.set(id, prepare().catch((e) => { this.sessions.delete(id); throw e; }));
    }
    return this.sessions.get(id);
  }

  defaultBounds() {
    const { workArea: a } = screen.getPrimaryDisplay();
    const width = Math.min(1200, a.width);
    const height = Math.min(800, a.height);
    const step = (this.windows.size % 8) * 28;
    return {
      x: Math.min(a.x + Math.round((a.width - width) / 2) + step, a.x + a.width - width),
      y: Math.min(a.y + Math.round((a.height - height) / 3) + step, a.y + a.height - height),
      width, height,
    };
  }

  /** A loading page reports many times a second; listeners hear about each browser at most every 100 ms. */
  changed(id) {
    this.dirty.add(id);
    this.changeTimer ??= setTimeout(() => {
      this.changeTimer = null;
      const ids = [...this.dirty];
      this.dirty.clear();
      for (const each of ids) if (this.windows.has(each)) this.emit('changed', each);
    }, CHANGE_INTERVAL_MS);
  }

  isOpen(id) { return this.windows.has(id); }
  openIds() { return [...this.windows.keys()]; }
  status(id) { return this.windows.get(id)?.status() ?? null; }
  focus(id) { this.windows.get(id)?.focus(); }
  close(id) { this.windows.get(id)?.close(); }
  place(id, bounds) { this.windows.get(id)?.place(bounds); }
  updateProfile(profile) { this.windows.get(profile.id)?.updateProfile(profile); }

  reload(id) {
    const view = this.windows.get(id);
    view?.reload(view.active, { quiet: true });
  }

  navigate(id, url) {
    if (!isAllowedUrl(url)) throw new Error('That link cannot be opened.');
    const view = this.windows.get(id);
    if (view?.active) view.loadQuietly(view.active, url);
  }

  reloadAll() { for (const id of this.openIds()) this.reload(id); }
  navigateAll(url) { for (const id of this.openIds()) this.navigate(id, url); }

  /** Brings every browser to the front in its current stacking order, activating only the top one. */
  focusAll() {
    const ids = [...this.stacking];
    for (const id of ids) this.windows.get(id)?.raise();
    this.focus(ids.at(-1));
  }

  async closeAll() {
    await Promise.all([...this.windows.values()].map((view) => new Promise((resolve) => {
      view.once('closed', resolve);
      view.close();
    })));
  }

  snapshot() { return this.stacking.map((id) => this.windows.get(id).snapshot()); }

  /** The window whose UI view this is. */
  commandFor(webContents) {
    return [...this.windows.values()].find((view) => view.ui === webContents) ?? null;
  }
}

module.exports = { BrowserManager };

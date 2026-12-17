'use strict';
const { EventEmitter } = require('node:events');
const { Menu, screen, session } = require('electron');
const { BrowserWindowView, isAllowedUrl } = require('./window');

const CHANGE_INTERVAL_MS = 100;
// Names the window of the Tabs layout. Its tabs carry the real profiles.
const SHARED_WINDOW = { id: 'tabs', name: 'PokePings Launcher', color: null };
const SHARED = Symbol('shared window');

/**
 * All open browsers. A profile is either in a window of its own or a tab of the one shared window (the "Tabs"
 * layout), never both. Everything outside goes by profile id and does not need to know which.
 */
class BrowserManager extends EventEmitter {
  constructor({ store, prepareSession, onOpenLauncher }) {
    super();
    this.store = store;
    this.prepareSession = prepareSession;
    this.onOpenLauncher = onOpenLauncher;
    this.windows = new Map();       // profileId -> window of its own, in the order they were opened
    this.shared = null;             // the window of the Tabs layout
    this.sharedOpening = null;      // promise while it is being made
    this.tabbed = new Set();        // profiles in the shared window, in the order they arrived
    this.sharedWindows = 0;         // counts shared windows, so their closes can be told apart
    this.stacking = [];             // profileIds or SHARED, the most recently focused last
    this.opening = new Map();       // profileId -> promise of opening it
    this.sessions = new Map();      // profileId -> promise of a prepared session; preparing twice would throw
    this.dirty = new Set();
    this.changeTimer = null;
    this.batch = null;              // { info(profileId), done() } of the queue holder, for the browsers' Done button
    // Electron's default menu would add its own Ctrl+R, Ctrl+W and zoom keys on top of ours. A Mac needs a menu
    // for Cmd+Q, Cmd+H and copy and paste, so it gets one with only those.
    Menu.setApplicationMenu(process.platform === 'darwin'
      ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }] }])
      : null);
  }

  /** `tabbed`: open it as a tab of the shared window instead of a window of its own. */
  /** `page`: a live page from the queue holder, which becomes the only tab of a new window of its own. */
  async open({ profile, tabs = [], activeTab = 0, bounds, maximized = false, tabbed = false, page }) {
    const { id } = profile;
    while (this.opening.has(id)) await this.opening.get(id).catch(() => {});
    const existing = this.windows.get(id);
    if (existing) {
      const added = tabs.map((url) => existing.newTab(url, { select: false }));
      if (added.length) existing.selectTab(added[activeTab] ?? added[0]);
      existing.focus();
      return;
    }
    if (this.tabbed.has(id)) {
      const ses = await this.sessionFor(profile);
      const added = tabs.map((url) => this.shared.newTab(url, { select: false, profile, session: ses }));
      if (added.length) this.shared.selectTab(added[activeTab] ?? added[0]);
      this.shared.focusProfile(id);
      return;
    }
    if (page) {
      const opening = this.create({ profile, tabs: [page.wc.getURL()], activeTab: 0, bounds, maximized, page })
        .finally(() => this.opening.delete(id));
      this.opening.set(id, opening);
      await opening;
      return;
    }
    const opening = (tabbed ? this.addToShared({ profile, tabs, activeTab, bounds, maximized }) : this.create({ profile, tabs, activeTab, bounds, maximized }))
      .finally(() => this.opening.delete(id));
    this.opening.set(id, opening);
    await opening;
  }

  async create({ profile, tabs, activeTab, bounds, maximized, page }) {
    const { id } = profile;
    const ses = await this.sessionFor(profile);
    const view = new BrowserWindowView({
      profile, session: ses, store: this.store, bounds: bounds ?? this.defaultBounds(), maximized, onOpenLauncher: this.onOpenLauncher,
      batch: this.batch,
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
    try { await view.open(tabs, activeTab, page ? { page } : {}); } catch (e) { view.close(); throw e; }
  }

  /**
   * Takes the page a profile is on out of its browser, still running, and closes the rest of that browser.
   * Returns { view, wc, favicon } or null. See ../holder.js.
   */
  detach(id, which = null) {
    const own = this.windows.get(id);
    if (own) {
      const page = own.detachTab(which && own.tabs.includes(which) ? which : own.active);
      own.close();
      return page;
    }
    const tab = which && this.shared?.tabs.includes(which) ? which : this.sharedPage(id);
    if (!tab) return null;
    const page = this.shared.detachTab(tab);
    if (this.shared && !this.shared.closed) this.shared.closeProfile(id);
    this.syncShared();
    return page;
  }

  /** The browsers' Done button shows or hides with the batch. */
  refreshBatch() {
    for (const view of [...this.windows.values(), ...(this.shared ? [this.shared] : [])]) view.changed();
  }

  /** A profile's tabs go into the shared window, which is made for the first one. */
  async addToShared({ profile, tabs, activeTab, bounds, maximized }) {
    const ses = await this.sessionFor(profile);
    while (this.sharedOpening) await this.sharedOpening.catch(() => {});
    const urls = tabs.length ? tabs : [undefined];
    if (this.shared) {
      const added = urls.map((url) => this.shared.newTab(url, { select: false, profile, session: ses }));
      this.shared.selectTab(added[activeTab] ?? added[0]);
      this.syncShared();
      return;
    }
    this.sharedOpening = this.createShared({ profile, session: ses, tabs, activeTab, bounds, maximized })
      .finally(() => { this.sharedOpening = null; });
    await this.sharedOpening;
  }

  async createShared({ profile, session: ses, tabs, activeTab, bounds, maximized }) {
    const view = new BrowserWindowView({
      profile: SHARED_WINDOW, session: ses, store: this.store, bounds: bounds ?? this.defaultBounds(), maximized,
      onOpenLauncher: this.onOpenLauncher, mixed: true, batch: this.batch,
    });
    const group = `shared-${++this.sharedWindows}`;
    this.shared = view;
    this.stacking.push(SHARED);
    view.on('changed', () => this.syncShared());
    view.on('focused', () => {
      this.stacking = [...this.stacking.filter((other) => other !== SHARED), SHARED];
      for (const id of this.tabbed) this.changed(id);
    });
    view.on('closed', () => {
      if (this.shared === view) this.shared = null;
      this.stacking = this.stacking.filter((other) => other !== SHARED);
      const gone = [...this.tabbed];
      this.tabbed.clear();
      for (const id of gone) {
        this.dirty.delete(id);
        this.emit('closed', id, { group });
      }
    });
    try { await view.open(tabs, activeTab, { profile, session: ses }); } catch (e) { view.close(); throw e; }
    this.syncShared();
  }

  /** Works out which profiles the shared window holds now: one whose last tab closed is closed. */
  syncShared() {
    const view = this.shared;
    if (!view || view.closed) return;
    const now = view.profileIds();
    for (const id of now) this.tabbed.add(id);
    for (const id of [...this.tabbed]) {
      if (now.includes(id)) { this.changed(id); continue; }
      this.tabbed.delete(id);
      this.dirty.delete(id);
      this.emit('closed', id);
    }
  }

  sessionFor(profile) {
    const { id } = profile;
    if (!this.sessions.has(id)) {
      const prepare = async () => {
        const ses = session.fromPartition(`persist:pp-${id}`);
        await this.prepareSession?.(ses, profile);
        ses.on('will-download', (_e, _item, wc) => (this.windows.get(id) ?? this.shared)?.onDownload(wc));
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
      for (const each of ids) if (this.isOpen(each)) this.emit('changed', each);
    }, CHANGE_INTERVAL_MS);
  }

  /** The tab of a profile in the shared window that commands act on. */
  sharedPage(id) { return this.tabbed.has(id) ? this.shared?.activeOf(id) ?? null : null; }

  isOpen(id) { return this.windows.has(id) || this.tabbed.has(id); }
  openIds() { return [...this.windows.keys(), ...this.tabbed]; }
  status(id) { return this.windows.get(id)?.status() ?? (this.tabbed.has(id) ? this.shared.status(id) : null); }

  focus(id) {
    if (this.windows.has(id)) this.windows.get(id).focus();
    else if (this.tabbed.has(id)) this.shared.focusProfile(id);
  }

  bringToFront(id) {
    if (this.windows.has(id)) this.windows.get(id).bringToFront();
    else if (this.tabbed.has(id)) {
      const tab = this.shared.activeOf(id);
      if (tab && tab !== this.shared.active) this.shared.selectTab(tab);
      this.shared.bringToFront();
    }
  }

  /** True when the person is working in this profile's browser. */
  isFocused(id) {
    if (this.windows.has(id)) return this.windows.get(id).isFocused();
    return this.tabbed.has(id) && this.shared.isFocused() && this.shared.activeOf(id) === this.shared.active;
  }

  close(id) {
    if (this.windows.has(id)) this.windows.get(id).close();
    else if (this.tabbed.has(id)) this.shared.closeProfile(id);
  }

  // Every profile in the shared window asks for a place; they all get the one window, so the last one wins.
  place(id, bounds) {
    if (this.windows.has(id)) this.windows.get(id).place(bounds);
    else if (this.tabbed.has(id)) this.shared.place(bounds);
  }

  updateProfile(profile) {
    if (this.windows.has(profile.id)) this.windows.get(profile.id).updateProfile(profile);
    else if (this.tabbed.has(profile.id)) this.shared.updateProfile(profile);
  }

  reload(id) {
    const view = this.windows.get(id);
    if (view) view.reload(view.active, { quiet: true });
    else if (this.sharedPage(id)) this.shared.reload(this.sharedPage(id), { quiet: true });
  }

  navigate(id, url) {
    if (!isAllowedUrl(url)) throw new Error('That link cannot be opened.');
    const view = this.windows.get(id);
    if (view?.active) view.loadQuietly(view.active, url);
    else if (this.sharedPage(id)) this.shared.loadQuietly(this.sharedPage(id), url);
  }

  reloadAll() { for (const id of this.openIds()) this.reload(id); }
  navigateAll(url) { for (const id of this.openIds()) this.navigate(id, url); }

  viewOf(entry) { return entry === SHARED ? this.shared : this.windows.get(entry); }

  /** Brings every browser to the front in its current stacking order, activating only the top one. */
  focusAll() {
    const entries = [...this.stacking];
    for (const entry of entries) this.viewOf(entry)?.raise();
    this.viewOf(entries.at(-1))?.focus();
  }

  async closeAll() {
    const views = [...this.windows.values(), ...(this.shared ? [this.shared] : [])];
    await Promise.all(views.map((view) => new Promise((resolve) => {
      view.once('closed', resolve);
      view.close();
    })));
  }

  snapshot() {
    return this.stacking.flatMap((entry) => (entry === SHARED
      ? (this.shared ? [...this.tabbed].map((id) => this.shared.snapshot(id)) : [])
      : [this.windows.get(entry).snapshot()]));
  }

  /** The window whose UI view this is. */
  commandFor(webContents) {
    if (this.shared?.ui === webContents) return this.shared;
    return [...this.windows.values()].find((view) => view.ui === webContents) ?? null;
  }
}

module.exports = { BrowserManager };

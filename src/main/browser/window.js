'use strict';
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { app, BaseWindow, WebContentsView, Menu, clipboard, dialog, nativeImage, screen } = require('electron');
const { resolveInput } = require('../url');
const { isWatched, readQueue, READ_PAGE } = require('../queue');

const TAB_STRIP_HEIGHT = 40;
// Quitting closes every window for good; only the person closing one holds its queues.
// Set by index.js once a quit is going ahead (the person may still cancel it when queues are held).
let quitting = false;
function markQuitting() { quitting = true; }
const CHROME_HEIGHT = 84;
const MIN_WIDTH = 400;
const MIN_HEIGHT = 300;
const NEW_TAB = 'pokepings://newtab/';
const ERROR_PAGE = 'pokepings://error/';
const ERR_ABORTED = -3;
const UI_FILE = path.join(__dirname, '../../renderer/browser/index.html');
const UI_PRELOAD = path.join(__dirname, '../../preload/browser.js');
const LOGO = path.join(__dirname, '../../renderer/shared/img/logo-96.png');
// Same values as --bg and --muted in shared/tokens.css; native surfaces cannot read CSS.
const DARK = '#0b0915';
const SYMBOLS = '#a8a3bd';

const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];
const MAX_REOPEN = 25;
const QUEUE_READ_MS = 2000;
const QUEUE_WORLD = 1077; // an isolated world of its own, so waiting-room pages cannot see or change the reader
const MAX_POPUPS = 10;
const MAX_FAVICON_BYTES = 150_000;
// Once pages in a window have opened this many tabs or popups within OPEN_WINDOW_MS, more are refused.
const MAX_OPENS = 20;
const OPEN_WINDOW_MS = 2000;
// How long after a view is hidden or removed Chromium may still move the focus because of it.
const FOCUS_GRACE_MS = 300;
// place() looks again this often, at most this many times, until the window is where it should be.
const PLACE_SETTLE_MS = 120;
const PLACE_TRIES = 8;

const PAGE_PREFERENCES = {
  sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
  // Spellcheck downloads dictionaries, and the app makes no requests of its own.
  spellcheck: false,
  safeDialogs: true, plugins: true, autoplayPolicy: 'document-user-activation-required',
};

/* ---------- pure helpers ---------- */

const alive = (wc) => Boolean(wc) && !wc.isDestroyed();

function parseUrl(url) {
  try { return new URL(url); } catch { return null; }
}

const isInternal = (url) => typeof url === 'string' && url.startsWith('pokepings:');
const isErrorPage = (url) => typeof url === 'string' && url.startsWith(ERROR_PAGE);

/** What the app itself may load in a tab. */
function isAllowedUrl(url) {
  const u = parseUrl(url);
  if (!u) return false;
  if (u.protocol === 'file:' && u.hostname) return false; // a network share would receive the Windows sign-in
  return ['http:', 'https:', 'file:', 'pokepings:'].includes(u.protocol) || u.href === 'about:blank';
}

/** What a page may navigate to or open. blob: carries its creator's origin and is how sites show receipts and PDFs. */
function isAllowedFromPage(url, from) {
  if (isInternal(url)) return isInternal(from);
  return isAllowedUrl(url) || /^blob:https?:/.test(url) || /^about:blank[#?]/.test(url);
}

/** The body, or null as soon as it is longer than max: a page chooses where its icon comes from. */
async function readCapped(response, max) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > max) {
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** Width and height a PNG or ICO file declares about itself, without decoding it. Null for other formats. */
function declaredSize(bytes) {
  if (!bytes || bytes.length < 24) return null;
  if (bytes.readUInt32BE(0) === 0x89504e47) return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (bytes.readUInt32LE(0) === 0x00010000) {
    // Icon entries hold at most 256 px, but an entry can contain a PNG that says otherwise.
    const count = bytes.readUInt16LE(4);
    let width = 0, height = 0;
    for (let i = 0; i < count && 6 + i * 16 + 16 <= bytes.length; i++) {
      const offset = bytes.readUInt32LE(6 + i * 16 + 12);
      const inner = declaredSize(bytes.subarray(offset));
      width = Math.max(width, inner?.width ?? (bytes[6 + i * 16] || 256));
      height = Math.max(height, inner?.height ?? (bytes[6 + i * 16 + 1] || 256));
    }
    return count ? { width, height } : null;
  }
  return null;
}

const errorPageUrl = (code, url) => `${ERROR_PAGE}?${new URLSearchParams({ code: String(code), url })}`;

/** The address a tab stands for: error pages count as the page that failed. */
function realUrl(url) {
  return isErrorPage(url) ? parseUrl(url)?.searchParams.get('url') || NEW_TAB : url;
}

function nextZoom(current, direction) {
  if (direction > 0) return ZOOM_STEPS.find((z) => z > current + 0.005) ?? ZOOM_STEPS.at(-1);
  return ZOOM_STEPS.findLast((z) => z < current - 0.005) ?? ZOOM_STEPS[0];
}

const REPEATABLE = new Set(['nextTab', 'previousTab', 'zoomIn', 'zoomOut']);

const IS_MAC = process.platform === 'darwin';

/**
 * Maps a before-input-event input to [command, payload], or null when the page should get the key.
 * On a Mac, Cmd does what Ctrl does on Windows; Ctrl+Tab still switches tabs there, as in every Mac browser.
 */
function shortcutFor(input, mac = IS_MAC) {
  let { control, meta } = input;
  const { type, key = '', code = '', shift, alt } = input;
  if (mac) {
    if (control && !meta && key.toLowerCase() === 'tab') meta = false;
    else if (control) return null; // Ctrl on a Mac belongs to the page
    else { control = meta; meta = false; }
  }
  if (type !== 'keyDown' || meta) return null;
  const k = key.toLowerCase();
  if (!control && !alt) {
    if (k === 'f5') return ['reload', { hard: Boolean(shift) }];
    if (shift) return null;
    if (k === 'f11') return ['fullscreen'];
    if (k === 'f12') return ['devTools'];
    return null;
  }
  if (alt && !control && !shift) {
    if (k === 'arrowleft') return ['back'];
    if (k === 'arrowright') return ['forward'];
    return null;
  }
  // Ctrl+Alt is AltGr on many keyboards and types characters.
  if (!control || alt) return null;
  if (k === 'tab') return [shift ? 'previousTab' : 'nextTab'];
  if (k === 'f5') return ['reload', { hard: true }];
  if (k === '+' || k === '=' || code === 'NumpadAdd') return ['zoomIn'];
  if (k === '-' || k === '_' || code === 'NumpadSubtract') return ['zoomOut'];
  if (shift) {
    return { t: ['reopenTab'], w: ['closeWindow'], r: ['reload', { hard: true }], i: ['devTools'] }[k] ?? null;
  }
  if (k === '0' || code === 'Numpad0') return ['zoomReset'];
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(code);
  if (digit) return ['tabNumber', { number: Number(digit[1]) }];
  return { t: ['newTab'], w: ['closeTab'], l: ['focusAddress'], r: ['reload', { hard: false }], f: ['findOpen'] }[k] ?? null;
}

/** Keeps a window reachable: if its title bar is on no monitor, centres it on the first work area. */
function fitBounds(bounds, workAreas) {
  const width = Math.max(MIN_WIDTH, Math.round(bounds.width) || 0);
  const height = Math.max(MIN_HEIGHT, Math.round(bounds.height) || 0);
  const x = Math.round(bounds.x);
  const y = Math.round(bounds.y);
  const reachable = workAreas.some((a) => {
    const across = Math.min(x + width, a.x + a.width) - Math.max(x, a.x);
    const down = Math.min(y + TAB_STRIP_HEIGHT, a.y + a.height) - Math.max(y, a.y);
    return across >= 100 && down >= 20;
  });
  if (reachable) return { x, y, width, height };
  const a = workAreas[0];
  const w = Math.min(width, a.width);
  const h = Math.min(height, a.height);
  return { x: a.x + Math.round((a.width - w) / 2), y: a.y + Math.round((a.height - h) / 2), width: w, height: h };
}

/** Size a maximized window returns to; one as large as the screen would make "restore" look broken. */
function restoredBounds(bounds, area) {
  if (bounds.width < area.width * 0.95 || bounds.height < area.height * 0.95) return bounds;
  const width = Math.max(MIN_WIDTH, Math.round(area.width * 0.75));
  const height = Math.max(MIN_HEIGHT, Math.round(area.height * 0.8));
  return { x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height };
}

/* ---------- native bits ---------- */

const icons = new Map();

/** The logo with a dot in the profile colour, so windows can be told apart in Alt+Tab and the taskbar. */
function profileIcon(color) {
  if (icons.has(color)) return icons.get(color);
  let icon = null;
  const logo = nativeImage.createFromPath(LOGO).resize({ width: 48, height: 48 });
  const rgb = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color ?? '');
  if (!logo.isEmpty() && rgb) {
    const [r, g, b] = rgb.slice(1).map((h) => parseInt(h, 16));
    const pixels = Buffer.from(logo.toBitmap());
    const [centre, radius] = [36, 11];
    for (let y = 0; y < 48; y++) {
      for (let x = 0; x < 48; x++) {
        const distance = Math.hypot(x - centre, y - centre);
        if (distance > radius) continue;
        pixels.set(distance > radius - 2.5 ? [0x15, 0x09, 0x0b, 255] : [b, g, r, 255], (y * 48 + x) * 4);
      }
    }
    icon = nativeImage.createFromBitmap(pixels, { width: 48, height: 48 });
  }
  icons.set(color, icon);
  return icon;
}

function editItems({ editFlags: f }) {
  return [
    { role: 'undo', label: 'Undo', enabled: f.canUndo },
    { type: 'separator' },
    { role: 'cut', label: 'Cut', enabled: f.canCut },
    { role: 'copy', label: 'Copy', enabled: f.canCopy },
    { role: 'paste', label: 'Paste', enabled: f.canPaste },
    { type: 'separator' },
    { role: 'selectAll', label: 'Select all', enabled: f.canSelectAll },
  ];
}

let nextTabId = 1;

/**
 * One browser window. A "page" below is anything that shows web content: a tab, or a popup window.
 * Page: { wc, target, crashed, navigation, leaveQuietly }. Tabs add { id, view, favicon... }, popups add { win }.
 * Emits 'changed', 'focused' and 'closed'.
 */
const sameQueue = (a, b) => (!a && !b) || Boolean(a && b && a.kind === b.kind && a.text === b.text && a.starts === b.starts && a.progress === b.progress
  && Math.abs((a.endsAt ?? 0) - (b.endsAt ?? 0)) < 1500);

class BrowserWindowView extends EventEmitter {
  /**
   * `mixed`: a window of tabs that each belong to their own profile (the "Tabs" layout). Then `profile` only names the
   * window, and every tab carries the profile and session it was opened with.
   */
  constructor({ profile, session, store, bounds, maximized, onOpenLauncher, mixed = false, batch = null }) {
    super();
    // { info(profileId), done() }: the queue batch the browser's profile is in (see ../holder.js), for the Done button.
    this.batch = batch;
    this.profile = profile;
    this.session = session;
    this.mixed = mixed;
    this.store = store;
    this.onOpenLauncher = onOpenLauncher;
    this.startMaximized = Boolean(maximized);
    this.closed = false;
    this.tabs = [];
    this.active = null;
    this.popups = new Set();
    this.closedTabs = [];
    this.lastSelected = new Map();    // profileId -> its tab selected last, in a mixed window
    this.recentOpens = [];
    this.fullscreenTab = null;         // tab whose page is in HTML fullscreen
    this.htmlMadeFullscreen = false;   // the window went fullscreen because of it, so it goes back with it
    this.showUiInFullscreen = false;
    this.handBack = null;              // see quietly
    this.placement = null;             // see place
    this.placeTimer = null;
    this.find = { open: false, text: '', matches: 0, active: 0 };
    this.stateTimer = null;
    this.uiCrashes = 0;
    this.queueTimer = setInterval(() => this.readQueues(), QUEUE_READ_MS);
    this.queueTimer.unref?.();

    const icon = profileIcon(profile.color);
    this.win = new BaseWindow({
      ...this.fit(bounds, maximized),
      minWidth: MIN_WIDTH, minHeight: MIN_HEIGHT, show: false, backgroundColor: DARK, title: profile.name,
      titleBarStyle: 'hidden',
      ...(IS_MAC
        ? { trafficLightPosition: { x: 12, y: Math.round((TAB_STRIP_HEIGHT - 16) / 2) } }
        : { titleBarOverlay: { color: DARK, symbolColor: SYMBOLS, height: TAB_STRIP_HEIGHT } }),
      ...(icon && { icon }),
    });
    this.win.removeMenu();

    this.uiView = new WebContentsView({
      webPreferences: { ...PAGE_PREFERENCES, plugins: false, preload: UI_PRELOAD },
    });
    this.uiView.setBackgroundColor(DARK);
    this.ui = this.uiView.webContents;
    this.win.contentView.addChildView(this.uiView);
    this.wireWindow();
    this.wireUi();
    this.layout();
  }

  /* ---------- window ---------- */

  wireWindow() {
    const { win } = this;
    const relayout = () => { if (!this.closed) { this.layout(); this.changed(); } };
    win.contentView.on('bounds-changed', relayout);
    for (const e of ['resize', 'maximize', 'unmaximize', 'restore', 'enter-full-screen', 'show']) win.on(e, relayout);
    win.on('move', () => this.changed());
    win.on('leave-full-screen', () => {
      if (this.closed) return;
      this.leaveHtmlFullscreen();
      this.showUiInFullscreen = false;
      relayout();
    });
    win.on('focus', () => {
      if (this.closed || this.returnFocus()) return;
      this.emit('focused');
      // Later, because focus that is handed straight back (see quietly) must not be pulled here again by the page.
      setImmediate(() => { if (!this.closed && alive(this.ui) && !this.ui.isFocused()) this.focusPage(); });
    });
    win.on('blur', () => { this.handBack = null; });
    // Back and forward buttons on a mouse.
    win.on('app-command', (_e, command) => {
      if (command === 'browser-backward') this.run('back');
      if (command === 'browser-forward') this.run('forward');
    });
    // The person closing a window that has a queue in it: that queue goes back to being held, not lost.
    win.on('close', (event) => {
      if (this.closingByApp || this.closed || quitting) return;
      const keep = this.tabs.filter((t) => this.keepable(t));
      if (!keep.length) return;
      event.preventDefault();
      this.closeByPerson(keep);
    });
    win.on('closed', () => this.dispose());
  }

  /** A page in a store's queue, or one taken back out of holding: closing it by hand holds it again. */
  keepable(tab) {
    return Boolean(this.batch?.hold) && alive(tab.wc) && !tab.crashed
      && (tab.fromHold || ['wait', 'early', 'turn'].includes(tab.queue?.kind));
  }

  /** What the person closes: queue pages go back to holding, the rest closes as usual. */
  closeByPerson(tabs) {
    const keep = tabs.filter((t) => this.keepable(t));
    const shut = tabs.filter((t) => !keep.includes(t));
    for (const tab of keep) if (!this.closed) this.batch.hold(this.profileOf(tab).id, tab);
    for (const tab of shut) if (!this.closed) this.closeTab(tab);
  }

  /** BaseWindow leaves its views' web contents running, so every one of them is ended here. */
  dispose() {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.stateTimer);
    clearTimeout(this.placeTimer);
    clearInterval(this.queueTimer);
    for (const popup of this.popups) if (!popup.win.isDestroyed()) popup.win.destroy();
    for (const wc of [...this.tabs.map((t) => t.wc), this.ui]) if (alive(wc)) wc.close();
    this.popups.clear();
    this.tabs = [];
    this.active = null;
    this.emit('closed');
  }

  /** Loads the UI and the first tabs, then shows the window without taking the focus. */
  async open(urls, activeTab, owner = {}) {
    const uiReady = new Promise((resolve) => {
      this.ui.once('did-finish-load', resolve);
      this.ui.once('did-fail-load', resolve);
      this.once('closed', resolve);
      setTimeout(resolve, 4000).unref();
    });
    this.ui.loadFile(UI_FILE).catch((e) => { if (!this.closed) console.error('Browser UI failed to load:', e.message); });
    for (const url of urls.length ? urls : [NEW_TAB]) this.addTab({ url: isAllowedUrl(url) ? url : NEW_TAB, select: false, ...owner });
    this.selectTab(this.tabs[activeTab] ?? this.tabs[0]);
    await uiReady;
    if (this.closed) throw new Error('This browser was closed while it was opening.');
    if (this.startMaximized && BaseWindow.getFocusedWindow()) this.quietly(() => this.win.maximize());
    else if (this.startMaximized) this.fillWithoutFocus();
    else this.win.showInactive();
    this.layout();
    this.changed();
  }

  /**
   * Runs something that makes Windows or Chromium activate this window although nobody asked for it: maximizing,
   * restoring, taking the focused view away, reviving a crashed page. There is no way to stop that, so the
   * focus goes straight back to the window of ours that had it. `graceMs` covers activation that comes later.
   */
  quietly(fn, graceMs = 0) {
    const before = BaseWindow.getFocusedWindow();
    // A minimized window (the launcher during a queue batch) is not handed the focus: that would bring it back up.
    if (!before || before === this.win || before.isMinimized()) { fn(); return; }
    this.handBack = { to: before, until: Date.now() + graceMs };
    try { fn(); } finally { this.returnFocus(); }
  }

  /**
   * Maximizing always activates a window, which would take the keyboard from whatever other program the person is
   * typing in. So the window fills the screen without being maximized, and becomes maximized once they click into it.
   */
  fillWithoutFocus() {
    this.win.setBounds(screen.getDisplayMatching(this.win.getBounds()).workArea);
    this.win.showInactive();
    this.maximizeOnFocus = true;
    this.win.once('focus', () => {
      if (!this.maximizeOnFocus || this.closed) return;
      this.maximizeOnFocus = false;
      this.win.maximize();
    });
  }

  /** True when the focus this window just got was not meant for it and has been given back. */
  returnFocus() {
    const { to, until } = this.handBack ?? {};
    if (!to) return false;
    if (Date.now() > until) this.handBack = null;
    if (this.closed || to.isDestroyed() || to.isMinimized() || !this.win.isFocused()) return false;
    to.focus();
    return true;
  }

  close() {
    if (this.closed || this.win.isDestroyed()) return;
    this.closingByApp = true;
    this.win.close();
  }

  focus() {
    if (this.closed) return;
    this.handBack = null;
    if (this.win.isMinimized()) this.win.restore();
    this.win.show();
    this.win.focus();
  }

  /**
   * Shows the window on top of every other program and gives it the keyboard, for a queue batch window that the
   * person is about to work in. Windows lets a program do that right after the person used it (they pressed Start);
   * staying on top for a moment covers the cases where it only flashes the taskbar instead.
   */
  bringToFront() {
    if (this.closed) return;
    this.handBack = null;
    if (this.win.isMinimized()) this.win.restore();
    this.win.setAlwaysOnTop(true);
    if (IS_MAC) app.focus({ steal: true });
    this.win.show();
    this.win.focus();
    this.win.moveTop();
    setTimeout(() => { if (!this.closed && !this.win.isDestroyed()) this.win.setAlwaysOnTop(false); }, 300).unref?.();
  }

  isFocused() { return !this.closed && !this.win.isDestroyed() && this.win.isFocused(); }

  raise() {
    if (this.closed) return;
    if (this.win.isMinimized()) this.win.showInactive();
    this.win.moveTop();
  }

  fit(bounds, maximized) {
    const { workArea } = screen.getDisplayMatching(bounds);
    return fitBounds(maximized ? restoredBounds(bounds, workArea) : bounds, [workArea, ...screen.getAllDisplays().map((d) => d.workArea)]);
  }

  /**
   * Windows finishes maximizing, restoring and un-minimizing a little after it is asked, and ignores or undoes
   * changes made meanwhile. So the wanted placement is kept and applied again until the window really has it;
   * a newer call replaces it, which makes the last call win.
   */
  place({ x, y, width, height, maximized }) {
    if (this.closed) return;
    this.placement = { bounds: this.fit({ x, y, width, height }, maximized), maximized: Boolean(maximized), tries: 0 };
    this.applyPlacement();
  }

  applyPlacement() {
    clearTimeout(this.placeTimer);
    const wanted = this.placement;
    if (this.closed || !wanted) return;
    const { win } = this;
    const { bounds, maximized } = wanted;
    const display = (rect) => screen.getDisplayMatching(rect).id;
    const same = (a, b) => ['x', 'y', 'width', 'height'].every((k) => a[k] === b[k]);
    const isMax = () => win.isMaximized() || Boolean(this.maximizeOnFocus);
    const settled = () => !win.isMinimized() && !win.isFullScreen() && isMax() === maximized
      && (maximized ? display(win.getBounds()) === display(bounds) : same(win.getBounds(), bounds));
    if (settled() || wanted.tries++ >= PLACE_TRIES) {
      // Checked once more after a pause: a maximize that was still under way can undo what was just set.
      if (wanted.confirmed || wanted.tries > PLACE_TRIES) { this.placement = null; return; }
      wanted.confirmed = true;
    } else {
      wanted.confirmed = false;
      this.quietly(() => {
        if (win.isFullScreen()) win.setFullScreen(false);
        if (win.isMinimized()) { win.showInactive(); return; }
        if (maximized && isMax() && display(win.getBounds()) === display(bounds)) return;
        this.maximizeOnFocus = false;
        if (win.isMaximized()) win.unmaximize();
        win.setBounds(bounds);
        // Crossing to a monitor with another scale makes Windows rescale the size that was just set.
        if (!same(win.getBounds(), bounds)) win.setBounds(bounds);
        if (maximized && BaseWindow.getFocusedWindow()) win.maximize();
        else if (maximized) this.fillWithoutFocus();
      }, PLACE_SETTLE_MS);
    }
    this.placeTimer = setTimeout(() => this.applyPlacement(), PLACE_SETTLE_MS);
  }

  layout() {
    if (this.closed || this.win.isDestroyed() || this.win.isMinimized()) return;
    const { width, height } = this.win.contentView.getBounds();
    const hidden = this.fullscreenTab || (this.win.isFullScreen() && !this.showUiInFullscreen);
    this.uiView.setVisible(!hidden);
    this.uiView.setBounds({ x: 0, y: 0, width, height: CHROME_HEIGHT });
    const top = hidden ? 0 : CHROME_HEIGHT;
    this.active?.view.setBounds({ x: 0, y: top, width, height: Math.max(0, height - top) });
  }

  /* ---------- state ---------- */

  changed() {
    if (this.closed) return;
    this.emit('changed');
    this.stateTimer ??= setTimeout(() => {
      this.stateTimer = null;
      if (this.closed) return;
      const title = `${(this.active && this.titleOf(this.active)) || 'New tab'} - ${this.profileOf(this.active).name}`;
      if (title !== this.win.getTitle()) this.win.setTitle(title);
      this.sendToUi('browser:state', this.getState());
    }, 16);
  }

  sendToUi(channel, ...args) {
    if (alive(this.ui) && !this.ui.isCrashed()) this.ui.send(channel, ...args);
  }

  urlOf(page) { return realUrl((alive(page.wc) && page.wc.getURL()) || page.target || NEW_TAB); }

  /**
   * What the address bar shows. A tab a page opened shows only what it has really loaded: its target may never load
   * while the opener writes its own content into it.
   */
  displayUrlOf(page) {
    if (page.openedByPage && !page.committed) return (alive(page.wc) && page.wc.getURL()) || 'about:blank';
    return this.urlOf(page);
  }

  /** blob: and similar addresses mean nothing once their page is gone. */
  reopenableUrl(page) {
    const url = this.urlOf(page);
    return isAllowedUrl(url) ? url : NEW_TAB;
  }

  titleOf(page) {
    const title = alive(page.wc) ? page.wc.getTitle() : '';
    if (title) return title;
    const url = this.urlOf(page);
    return isInternal(url) ? 'New tab' : parseUrl(url)?.host || url;
  }

  /**
   * Reads the wait shown on store waiting-room pages (see ../queue.js), for the launcher's tiles. Pages on any other
   * site are never read.
   */
  readQueues() {
    if (this.closed) return;
    for (const page of this.tabs) {
      if (!alive(page.wc) || page.crashed) continue;
      if (!isWatched(this.urlOf(page))) {
        if (page.queue) { page.queue = null; this.changed(); }
        continue;
      }
      if (page.readingQueue) continue;
      page.readingQueue = true;
      page.wc.executeJavaScriptInIsolatedWorld(QUEUE_WORLD, [{ code: READ_PAGE }])
        .then((result) => readQueue(result), () => null)
        .then((found) => {
          page.readingQueue = false;
          const queue = found?.kind === 'early' && found.seconds !== null
            ? { kind: 'early', endsAt: Date.now() + found.seconds * 1000, starts: found.starts }
            : found;
          if (sameQueue(page.queue, queue) || this.closed) return;
          page.queue = queue;
          this.changed();
        });
    }
  }

  /** The profile a page belongs to. Popups and tabs carry theirs; in a window of one profile it is the window's. */
  profileOf(page) { return page?.profile ?? this.profile; }
  sessionOf(page) { return page?.session ?? this.session; }

  getState() {
    const { active } = this;
    // In a mixed window every browser has a number, its place in the launcher's list, to jump to it by.
    const numbers = this.mixed ? new Map(this.store.profiles.map((p, i) => [p.id, i + 1])) : null;
    const shown = (profile) => ({ id: profile.id, name: profile.name, color: profile.color, ...(numbers && { number: numbers.get(profile.id) ?? null }) });
    const history = active && alive(active.wc) ? active.wc.navigationHistory : null;
    const open = !this.closed && !this.win.isDestroyed();
    return {
      profile: shown(this.profileOf(active)),
      mixed: this.mixed,
      tabs: this.tabs.filter((t) => alive(t.wc)).map((t) => ({
        id: t.id, title: this.titleOf(t), url: this.displayUrlOf(t), favicon: t.favicon,
        loading: t.wc.isLoading(), audible: t.wc.isCurrentlyAudible(), muted: t.wc.isAudioMuted(),
        ...(this.mixed && { profile: shown(this.profileOf(t)) }),
      })),
      ...(this.mixed && {
        browsers: [...new Map(this.tabs.map((t) => [this.profileOf(t).id, this.profileOf(t)])).values()]
          .map(shown).sort((a, b) => (a.number ?? Infinity) - (b.number ?? Infinity)),
      }),
      activeId: active?.id ?? null,
      canGoBack: Boolean(history?.canGoBack()),
      canGoForward: Boolean(history?.canGoForward()),
      maximized: open && (this.win.isMaximized() || Boolean(this.maximizeOnFocus)),
      fullscreen: open && this.win.isFullScreen(),
      zoom: history ? active.wc.getZoomFactor() : 1,
      find: { open: this.find.open, matches: this.find.matches, active: this.find.active },
      batch: (active && this.batch?.info(this.profileOf(active).id)) ?? null,
    };
  }

  /** In a mixed window, the tabs of one profile; else all of them. */
  tabsOf(profileId) {
    return this.mixed ? this.tabs.filter((t) => this.profileOf(t).id === profileId) : this.tabs;
  }

  /** The tab of a profile that its tile and its commands act on: the selected one if it is theirs, else their last. */
  activeOf(profileId) {
    const own = this.tabsOf(profileId);
    if (own.includes(this.active)) return this.active;
    const last = this.lastSelected.get(profileId);
    return own.includes(last) ? last : (own.at(-1) ?? null);
  }

  profileIds() {
    return this.mixed ? [...new Set(this.tabs.map((t) => this.profileOf(t).id))] : [this.profile.id];
  }

  status(profileId = this.profile.id) {
    const active = this.activeOf(profileId);
    return {
      status: active?.crashed ? 'crashed' : 'open',
      title: active ? this.titleOf(active) : '',
      tabs: this.tabsOf(profileId).length,
      loading: Boolean(active && alive(active.wc) && active.wc.isLoading()),
      queue: active?.queue ?? null,
    };
  }

  snapshot(profileId = this.profile.id) {
    const own = this.tabsOf(profileId);
    return {
      profileId,
      tabs: own.map((t) => this.reopenableUrl(t)),
      activeTab: Math.max(0, own.indexOf(this.activeOf(profileId))),
      bounds: this.win.getNormalBounds(),
      maximized: this.win.isMaximized() || Boolean(this.maximizeOnFocus),
      ...(this.mixed && { tabbed: true }),
    };
  }

  updateProfile(profile) {
    if (this.closed) return;
    if (this.mixed) {
      for (const t of this.tabs) if (t.profile?.id === profile.id) t.profile = profile;
      for (const p of this.popups) if (p.profile?.id === profile.id) p.profile = profile;
      this.changed();
      return;
    }
    if (profile.color !== this.profile.color && profileIcon(profile.color)) this.win.setIcon(profileIcon(profile.color));
    this.profile = profile;
    this.changed();
  }

  /** Selects a profile's tab and brings the window up. */
  focusProfile(profileId) {
    const tab = this.activeOf(profileId);
    if (tab && tab !== this.active) this.selectTab(tab);
    this.focus();
  }

  /** Closes one profile's tabs. Its last tab takes the window with it, like any last tab. */
  closeProfile(profileId) {
    for (const t of [...this.tabsOf(profileId)]) if (!this.closed) this.removeTab(t);
  }

  /* ---------- tabs ---------- */

  /** `adopt` is the web contents Chromium already made for window.open, which keeps window.opener working. */
  /** `page` is a live page taken out of another window (see detachTab), which moves in as it is, without loading. */
  addTab({ url, adopt, page, loadOptions, opener, select = true, index, profile, session }) {
    // A tab stays in the profile it came from: the page that opened it, else the tab it was made next to.
    const from = opener ?? this.active;
    profile ??= this.profileOf(from);
    session ??= this.sessionOf(from);
    const view = page?.view ?? new WebContentsView({
      webPreferences: { ...PAGE_PREFERENCES, session }, ...(adopt && { webContents: adopt }),
    });
    const tab = {
      id: nextTabId++, view, wc: view.webContents, target: page ? view.webContents.getURL() : url, openerId: opener?.id, openedByPage: Boolean(adopt),
      favicon: page?.favicon ?? null, committed: Boolean(page), crashed: false, navigation: 0, origin: page ? parseUrl(view.webContents.getURL())?.origin : undefined,
      ...(this.mixed && { profile, session }),
    };
    if (index === undefined) {
      index = this.tabs.length;
      const from = opener ? this.tabs.indexOf(opener) : -1;
      if (from >= 0) {
        index = from + 1;
        while (this.tabs[index]?.openerId === opener.id) index++;
      }
    }
    this.tabs.splice(index, 0, tab);
    view.setBackgroundColor(isInternal(url) ? DARK : '#ffffff');
    view.setVisible(false);
    this.win.contentView.addChildView(view);
    // Hidden tabs get a real size too, or their pages would lay out for a 0 px screen.
    const { width, height } = this.win.contentView.getBounds();
    view.setBounds({ x: 0, y: CHROME_HEIGHT, width, height: Math.max(0, height - CHROME_HEIGHT) });
    this.wirePage(tab, () => !this.closed && this.tabs.includes(tab));
    this.wireTab(tab);
    if (page) {
      tab.fromHold = true;
      // The old window's listeners stay on these web contents but do nothing; these are the ones it answers to now.
      view.webContents.setBackgroundThrottling(true);
      view.webContents.setAudioMuted(false);
      view.setBackgroundColor('#ffffff');
    } else if (!adopt) this.load(tab, url, loadOptions);
    if (select) this.selectTab(tab);
    this.changed();
    return tab;
  }

  selectTab(tab) {
    if (!tab || this.closed) return;
    const previous = this.active;
    if (this.mixed) this.lastSelected.set(this.profileOf(tab).id, tab);
    if (previous !== tab) {
      this.leaveHtmlFullscreen();
      this.closeFind();
      this.active = tab;
      this.layout();
      tab.view.setVisible(true);
      // Hiding or removing the view that last had the focus makes Chromium focus another one, window included.
      this.quietly(() => previous?.view.setVisible(false), FOCUS_GRACE_MS);
    }
    this.focusPage();
    this.changed();
  }

  // Focusing web contents also activates its window, so a background window must not do it.
  focusPage() {
    if (!this.closed && this.win.isFocused() && this.active && alive(this.active.wc)) this.active.wc.focus();
  }

  focusUi() {
    this.leaveHtmlFullscreen();
    if (this.win.isFullScreen()) { this.showUiInFullscreen = true; this.layout(); }
    if (this.win.isFocused() && alive(this.ui)) this.ui.focus();
  }

  focusAddress() {
    this.focusUi();
    this.sendToUi('browser:focus-address');
  }

  newTab(url = NEW_TAB, options) {
    if (!isAllowedUrl(url)) throw new Error('That link cannot be opened.');
    const tab = this.addTab({ url, ...options });
    if (this.active === tab && url === NEW_TAB) this.focusAddress();
    return tab;
  }

  closeTab(tab) {
    const index = this.tabs.indexOf(tab);
    if (index < 0) return;
    const url = this.reopenableUrl(tab);
    if (url !== NEW_TAB) {
      this.closedTabs.push({ url, index, ...(this.mixed && { profile: tab.profile, session: tab.session }) });
      if (this.closedTabs.length > MAX_REOPEN) this.closedTabs.shift();
    }
    this.removeTab(tab);
  }

  /** The last tab takes the window with it. Its web contents may already be gone. */
  removeTab(tab) {
    const index = this.tabs.indexOf(tab);
    if (index < 0) return;
    if (this.tabs.length === 1) { this.close(); return; }
    if (this.active === tab) this.selectTab(this.tabs[index + 1] ?? this.tabs[index - 1]);
    this.tabs.splice(index, 1);
    for (const [id, t] of this.lastSelected) if (t === tab) this.lastSelected.delete(id);
    this.quietly(() => {
      this.win.contentView.removeChildView(tab.view);
      if (alive(tab.wc)) tab.wc.close();
    }, FOCUS_GRACE_MS);
    this.changed();
  }

  /**
   * Takes a tab out of this window with its page still running, for the queue holder. Nothing is reloaded: the page
   * keeps its place in a waiting room. A window left without tabs closes. Returns { view, wc, favicon } or null.
   */
  detachTab(tab) {
    const index = this.tabs.indexOf(tab);
    if (index < 0 || !alive(tab.wc)) return null;
    if (this.fullscreenTab === tab) this.endHtmlFullscreen();
    if (this.active === tab && this.tabs.length > 1) this.selectTab(this.tabs[index + 1] ?? this.tabs[index - 1]);
    this.tabs.splice(index, 1);
    if (this.active === tab) this.active = null;
    for (const [id, t] of this.lastSelected) if (t === tab) this.lastSelected.delete(id);
    this.quietly(() => this.win.contentView.removeChildView(tab.view), FOCUS_GRACE_MS);
    if (!this.tabs.length) this.close();
    else this.changed();
    return { view: tab.view, wc: tab.wc, favicon: tab.favicon };
  }

  reopenTab() {
    const last = this.closedTabs.pop();
    if (last) this.addTab({ url: last.url, index: Math.min(last.index, this.tabs.length), profile: last.profile, session: last.session });
  }

  tabById(id) { return id === undefined ? this.active : this.tabs.find((t) => t.id === id); }

  stepTab(step) {
    const index = this.tabs.indexOf(this.active);
    this.selectTab(this.tabs[(index + step + this.tabs.length) % this.tabs.length]);
  }

  wireTab(tab) {
    const { wc } = tab;
    const on = (event, fn) => wc.on(event, (...args) => { if (!this.closed && this.tabs.includes(tab)) fn(...args); });
    for (const e of ['did-start-loading', 'did-stop-loading', 'page-title-updated', 'audio-state-changed', 'did-navigate-in-page']) {
      on(e, () => this.changed());
    }
    on('did-navigate', (_e, url) => {
      tab.committed = true;
      tab.view.setBackgroundColor(isInternal(url) ? DARK : '#ffffff');
      const origin = parseUrl(url)?.origin;
      if (origin !== tab.origin) tab.favicon = null;
      tab.origin = origin;
      if (tab === this.active) this.closeFind();
      this.changed();
    });
    on('page-favicon-updated', (_e, urls) => this.loadFavicon(tab, urls));
    on('found-in-page', (_e, result) => {
      if (tab !== this.active || !this.find.open || !this.find.text) return;
      this.find.matches = result.matches;
      this.find.active = result.activeMatchOrdinal;
      this.changed();
    });
    on('zoom-changed', (_e, direction) => { if (tab === this.active) this.run(direction === 'in' ? 'zoomIn' : 'zoomOut'); });
    on('focus', () => {
      if (!this.showUiInFullscreen) return;
      this.showUiInFullscreen = false;
      this.layout();
    });
    on('enter-html-full-screen', () => {
      if (tab !== this.active) return;
      this.fullscreenTab = tab;
      if (!this.win.isFullScreen()) { this.htmlMadeFullscreen = true; this.win.setFullScreen(true); }
      this.layout();
      this.changed();
    });
    on('leave-html-full-screen', () => { if (this.fullscreenTab === tab) this.endHtmlFullscreen(); });
    // window.close() by the page, or anything else that ended the web contents behind our back.
    on('close', () => this.removeTab(tab));
    on('destroyed', () => this.removeTab(tab));
  }

  leaveHtmlFullscreen() {
    const tab = this.fullscreenTab;
    if (!tab) return;
    if (alive(tab.wc) && !tab.wc.isCrashed()) tab.wc.executeJavaScript('document.exitFullscreen()').catch(() => {});
    this.endHtmlFullscreen();
  }

  endHtmlFullscreen() {
    this.fullscreenTab = null;
    const restore = this.htmlMadeFullscreen;
    this.htmlMadeFullscreen = false;
    if (restore && this.win.isFullScreen()) this.win.setFullScreen(false);
    this.layout();
    this.changed();
  }

  /** Fetched with the profile's own session and handed to the UI as data, so the UI never touches the network. */
  async loadFavicon(tab, urls) {
    const url = urls.find((u) => /^(https?|data):/.test(u));
    const { navigation } = tab;
    let favicon = null;
    try {
      if (url?.startsWith('data:')) {
        if (url.startsWith('data:image/') && url.length <= MAX_FAVICON_BYTES) favicon = url;
      } else if (url) {
        const response = await this.sessionOf(tab).fetch(url, { signal: AbortSignal.timeout(10_000) });
        const type = (response.headers.get('content-type') ?? '').split(';')[0].trim();
        if (response.ok && (!type || type.startsWith('image/') || type === 'application/octet-stream')) {
          const bytes = await readCapped(response, MAX_FAVICON_BYTES);
          // Decoding happens in this unsandboxed process, so only images that say they are small are decoded here.
          const size = declaredSize(bytes);
          const image = size && size.width <= 256 && size.height <= 256 ? nativeImage.createFromBuffer(bytes) : nativeImage.createEmpty();
          if (!image.isEmpty()) {
            favicon = (image.getSize().width > 32 ? image.resize({ width: 32, quality: 'best' }) : image).toDataURL();
          } else if (bytes?.length && bytes.length <= 32_000) { // drawn by the sandboxed toolbar instead
            favicon = `data:${type.startsWith('image/') ? type : 'image/x-icon'};base64,${bytes.toString('base64')}`;
          }
        }
      }
    } catch { /* The UI shows its own placeholder. */ }
    if (this.closed || tab.navigation !== navigation || !this.tabs.includes(tab)) return;
    tab.favicon = favicon;
    this.changed();
  }

  /** A link that turned out to be a download leaves an empty tab behind. */
  onDownload(wc) {
    const tab = this.tabs.find((t) => t.wc === wc);
    if (!tab || tab.committed) return;
    setTimeout(() => {
      if (this.closed || tab.committed || !this.tabs.includes(tab)) return;
      if (this.tabs.length > 1) this.removeTab(tab);
      else this.load(tab, NEW_TAB);
    }, 250);
  }

  /* ---------- pages: shared by tabs and popups ---------- */

  load(page, url, options) {
    if (!alive(page.wc)) return;
    page.target = url;
    page.wc.loadURL(url, options).catch(() => {});   // failures arrive through did-fail-load
  }

  /** For commands that act on many windows: skips the page's "leave this page?" question. */
  loadQuietly(page, url) {
    page.leaveQuietly = true;
    this.load(page, url);
  }

  reload(page, { hard = false, quiet = false } = {}) {
    if (!page || !alive(page.wc)) return;
    if (quiet) page.leaveQuietly = true;
    if (page.wc.isCrashed() && !page.win) this.quietly(() => {}, 3000);
    const url = page.wc.getURL();
    if (isErrorPage(url) || !url) this.load(page, realUrl(url) || page.target || NEW_TAB);
    else if (hard) page.wc.reloadIgnoringCache();
    else page.wc.reload();
  }

  showError(page, code, url) {
    const { navigation } = page;
    // Starting a load while Chromium is still reporting the previous one is unsafe.
    setImmediate(() => {
      if (page.navigation !== navigation || !page.isLive()) return;
      page.wc.loadURL(errorPageUrl(code, url)).catch(() => {});
    });
  }

  /** Failed loads leave an entry of their own in the history; without this, Back would land on it and fail again. */
  pruneHistory(page) {
    const history = page.wc.navigationHistory;
    const active = history.getActiveIndex();
    const here = history.getEntryAtIndex(active)?.url;
    const failed = isErrorPage(here) ? realUrl(here) : null;
    for (let i = history.length() - 1; i >= 0; i--) {
      if (i === active) continue;
      const { url } = history.getEntryAtIndex(i);
      if (isErrorPage(url) || (i === active - 1 && failed && url === failed)) history.removeEntryAtIndex(i);
    }
  }

  wirePage(page, isLive) {
    const { wc } = page;
    page.isLive = () => isLive() && alive(wc);
    const on = (event, fn) => wc.on(event, (...args) => { if (page.isLive()) fn(...args); });

    const guard = (details) => {
      if (!isAllowedFromPage(details.url, wc.getURL())) details.preventDefault();
    };
    on('will-navigate', guard);
    // A server can never redirect onto our own pages, whatever page the tab is on now.
    on('will-redirect', (details) => {
      if (details.isMainFrame && (isInternal(details.url) || !isAllowedFromPage(details.url, wc.getURL()))) details.preventDefault();
    });
    on('did-start-navigation', (details) => { if (details.isMainFrame && !details.isSameDocument) page.navigation++; });
    on('did-navigate', (_e, url) => {
      page.leaveQuietly = false;
      if (!isErrorPage(url)) {
        page.crashed = false;
        page.target = url;
      }
      this.pruneHistory(page);
    });
    on('did-fail-load', (_e, code, description, url, isMainFrame) => {
      if (!isMainFrame || code === ERR_ABORTED || isInternal(url)) return;
      page.leaveQuietly = false;
      page.crashed = false;
      this.showError(page, description || code, url || page.target);
    });
    on('render-process-gone', (_e, { reason }) => {
      if (reason === 'clean-exit') return;
      if (this.fullscreenTab === page) this.endHtmlFullscreen();
      // Chromium focuses a page when it comes back from a crash, which would pull a background window to the front.
      if (!page.win) this.quietly(() => {}, 3000);
      // If the explanation page dies as well, stop there instead of looping.
      if (!page.crashed) this.showError(page, 'crashed', this.urlOf(page));
      page.crashed = true;
      page.leaveQuietly = false;
      this.changed();
    });
    on('will-prevent-unload', (event) => {
      if (page.leaveQuietly) { event.preventDefault(); return; }
      const answer = dialog.showMessageBoxSync(page.win ?? this.win, {
        type: 'question', message: 'Leave this page?', detail: 'Changes you made may not be saved.',
        buttons: ['Leave', 'Stay'], defaultId: 0, cancelId: 1, noLink: true, title: this.profileOf(page).name,
      });
      if (answer === 0) event.preventDefault();
    });
    on('before-input-event', (event, input) => this.onKey(event, input, page));
    on('context-menu', (_e, params) => this.popupMenu(this.pageMenu(page, params), page.win));
    on('did-create-window', (win) => this.addPopup(win, page));
    wc.setWindowOpenHandler((details) => this.onWindowOpen(page, details));
  }

  onWindowOpen(page, { url, disposition, referrer, postBody }) {
    const target = url || 'about:blank';
    const now = Date.now();
    this.recentOpens = this.recentOpens.filter((t) => now - t < OPEN_WINDOW_MS);
    if (!page.isLive() || !isAllowedFromPage(target, page.wc.getURL()) || this.recentOpens.length >= MAX_OPENS) return { action: 'deny' };
    this.recentOpens.push(now);
    const webPreferences = { ...PAGE_PREFERENCES, session: this.sessionOf(page) };

    if (disposition === 'new-window') {
      if (this.popups.size >= MAX_POPUPS) return { action: 'deny' };
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          parent: this.win, show: false, useContentSize: true, backgroundColor: '#ffffff', minWidth: 200, minHeight: 150,
          title: this.profileOf(page).name,
          webPreferences,
        },
      };
    }
    return {
      action: 'allow',
      outlivesOpener: true,
      overrideBrowserWindowOptions: { webPreferences },
      createWindow: (options) => {
        // Chromium passes no web contents for rel=noopener links; then loading, with referrer and form data, is up to us.
        const loadOptions = {
          ...(referrer?.url && { httpReferrer: referrer }),
          ...(postBody && {
            postData: postBody.data,
            extraHeaders: `content-type: ${postBody.contentType}${postBody.boundary ? `; boundary=${postBody.boundary}` : ''}`,
          }),
        };
        return this.addTab({
          url: target, adopt: options.webContents, loadOptions, opener: page, select: disposition !== 'background-tab',
        }).wc;
      },
    };
  }

  addPopup(win, opener) {
    const popup = {
      win, wc: win.webContents, target: win.webContents.getURL(), crashed: false, navigation: 0,
      ...(this.mixed && { profile: this.profileOf(opener), session: this.sessionOf(opener) }),
    };
    const inFront = this.win.isFocused() || [...this.popups].some((p) => p.win.isFocused());
    this.popups.add(popup);
    win.removeMenu();
    win.on('closed', () => this.popups.delete(popup));
    this.wirePage(popup, () => !this.closed && this.popups.has(popup) && !win.isDestroyed());
    // No address bar here, so the title says which site is asking for a password.
    const retitle = () => {
      if (!popup.isLive()) return;
      let origin = '';
      try { origin = popup.wc.mainFrame.origin; } catch { /* frame gone */ }
      const host = origin && origin !== 'null' ? parseUrl(origin)?.host : '';
      win.setTitle([host || '(no address)', popup.wc.getTitle(), this.profileOf(popup).name].filter(Boolean).join(' - '));
    };
    popup.wc.on('page-title-updated', (event) => { event.preventDefault(); retitle(); });
    popup.wc.on('did-navigate', retitle);
    retitle();
    if (inFront) win.show();
    else win.showInactive();
  }

  /* ---------- keyboard, commands, menus ---------- */

  wireUi() {
    const { ui } = this;
    const on = (event, fn) => ui.on(event, (...args) => { if (!this.closed && alive(ui)) fn(...args); });
    ui.setWindowOpenHandler(() => ({ action: 'deny' }));
    on('will-navigate', (details) => details.preventDefault());
    on('before-input-event', (event, input) => this.onKey(event, input));
    on('did-finish-load', () => this.changed());
    on('context-menu', (_e, params) => { if (params.isEditable) this.popupMenu(editItems(params)); });
    on('render-process-gone', () => {
      if (++this.uiCrashes > 5) return;
      setTimeout(() => { if (!this.closed && alive(ui)) ui.reload(); }, 200 * this.uiCrashes);
    });
  }

  onKey(event, input, page) {
    const shortcut = shortcutFor(input);
    if (!shortcut) return;
    const [name, payload] = shortcut;
    // Popups have no tabs or toolbar; keys that need them stay with the page.
    const popupAction = page?.win && {
      closeTab: () => page.win.close(),
      closeWindow: () => page.win.close(),
      reload: () => this.reload(page, payload),
      back: () => page.wc.navigationHistory.goBack(),
      forward: () => page.wc.navigationHistory.goForward(),
      devTools: () => page.wc.toggleDevTools(),
    }[name];
    if (page?.win && !popupAction) return;
    event.preventDefault();
    if (input.isAutoRepeat && !REPEATABLE.has(name)) return;
    // Closing web contents from inside one of its own events would pull it out from under Chromium.
    setImmediate(() => {
      if (!popupAction) this.run(name, payload);
      else if (page.isLive()) popupAction();
    });
  }

  /** Runs a command from our own side, where nobody is waiting for an error. */
  run(name, payload) {
    try { this.command(name, payload); } catch (e) { console.error(`Command ${name} failed:`, e.message); }
  }

  command(name, payload) {
    if (!Object.hasOwn(COMMANDS, name)) throw new Error(`Unknown command: ${name}`);
    if (!this.closed && this.active) COMMANDS[name](this, payload ?? {});
  }

  zoom(factor) {
    this.active.wc.setZoomFactor(factor);
    this.changed();
  }

  findText(text, forward) {
    const { wc } = this.active;
    this.find.open = true;
    if (!text) {
      wc.stopFindInPage('clearSelection');
      Object.assign(this.find, { text: '', matches: 0, active: 0 });
    } else {
      wc.findInPage(text, { forward, findNext: text !== this.find.text });
      this.find.text = text;
    }
    this.changed();
  }

  closeFind() {
    if (!this.find.open) return;
    if (this.active && alive(this.active.wc)) this.active.wc.stopFindInPage('keepSelection');
    this.find = { open: false, text: '', matches: 0, active: 0 };
    this.changed();
  }

  popupMenu(items, win = this.win) {
    // Held on to because a menu that is garbage collected disappears.
    this.menu = Menu.buildFromTemplate(items);
    this.menu.popup({ window: win });
  }

  item(label, name, payload, options) {
    return { label, click: () => this.run(name, payload), registerAccelerator: false, ...options };
  }

  pageMenu(page, p) {
    const { wc } = page;
    const when = (fn) => () => { if (page.isLive()) fn(); };
    const sections = [];
    if (p.linkURL) {
      sections.push([
        ...(isAllowedFromPage(p.linkURL, wc.getURL())
          ? [{ label: 'Open link in new tab', click: () => { if (!this.closed) this.addTab({ url: p.linkURL, opener: page, select: false }); } }]
          : []),
        { label: 'Copy link', click: () => clipboard.writeText(p.linkURL) },
      ]);
    }
    if (p.mediaType === 'image' && p.srcURL) {
      sections.push([
        { label: 'Save image', click: when(() => wc.downloadURL(p.srcURL)) },
        ...(p.hasImageContents ? [{ label: 'Copy image', click: when(() => wc.copyImageAt(p.x, p.y)) }] : []),
        ...(/^https?:/.test(p.srcURL) ? [{ label: 'Copy image link', click: () => clipboard.writeText(p.srcURL) }] : []),
      ]);
    }
    if (p.isEditable) sections.push(editItems(p));
    else if (p.selectionText.trim()) sections.push([{ role: 'copy', label: 'Copy' }]);
    if (!p.linkURL && !p.isEditable && p.mediaType === 'none') {
      const history = wc.navigationHistory;
      sections.push([
        { label: 'Back', accelerator: 'Alt+Left', registerAccelerator: false, enabled: history.canGoBack(), click: when(() => history.goBack()) },
        { label: 'Forward', accelerator: 'Alt+Right', registerAccelerator: false, enabled: history.canGoForward(), click: when(() => history.goForward()) },
        { label: 'Reload', accelerator: 'CmdOrCtrl+R', registerAccelerator: false, click: when(() => this.reload(page)) },
      ]);
    }
    sections.push([{ label: 'Inspect', click: when(() => wc.inspectElement(p.x, p.y)) }]);
    return sections.flatMap((s, i) => (i ? [{ type: 'separator' }, ...s] : s));
  }

  tabMenu(tab) {
    const others = this.tabs.filter((t) => t !== tab);
    const right = this.tabs.slice(this.tabs.indexOf(tab) + 1);
    const closeEach = (tabs) => () => this.closeByPerson(tabs);
    return [
      this.item('Reload', 'reload', { id: tab.id }),
      this.item('Duplicate', 'duplicateTab', { id: tab.id }),
      this.item(tab.wc.isAudioMuted() ? 'Unmute tab' : 'Mute tab', 'toggleMute', { id: tab.id }),
      { type: 'separator' },
      this.item('Close tab', 'closeTab', { id: tab.id }, { accelerator: 'CmdOrCtrl+W' }),
      { label: 'Close other tabs', enabled: others.length > 0, click: closeEach(others) },
      { label: 'Close tabs to the right', enabled: right.length > 0, click: closeEach(right) },
      { type: 'separator' },
      this.item('Reopen closed tab', 'reopenTab', {}, { accelerator: 'CmdOrCtrl+Shift+T', enabled: this.closedTabs.length > 0 }),
    ];
  }

  appMenu() {
    return [
      this.item('New tab', 'newTab', {}, { accelerator: 'CmdOrCtrl+T' }),
      this.item('Reopen closed tab', 'reopenTab', {}, { accelerator: 'CmdOrCtrl+Shift+T', enabled: this.closedTabs.length > 0 }),
      { type: 'separator' },
      this.item('Find in page', 'findOpen', {}, { accelerator: 'CmdOrCtrl+F' }),
      this.item('Zoom in', 'zoomIn', {}, { accelerator: 'CmdOrCtrl+Plus' }),
      this.item('Zoom out', 'zoomOut', {}, { accelerator: 'CmdOrCtrl+-' }),
      this.item('Reset zoom', 'zoomReset', {}, { accelerator: 'CmdOrCtrl+0' }),
      this.item('Full screen', 'fullscreen', {}, { accelerator: 'F11' }),
      { type: 'separator' },
      this.item('Open launcher', 'openLauncher'),
      this.item('Developer tools', 'devTools', {}, { accelerator: 'F12' }),
      { type: 'separator' },
      this.item('Close window', 'closeWindow', {}, { accelerator: 'CmdOrCtrl+Shift+W' }),
    ];
  }
}

// Each runs with an open window `w` that has an active tab.
const COMMANDS = {
  newTab: (w, { url }) => w.newTab(url || NEW_TAB),
  closeTab: (w, { id }) => { const tab = w.tabById(id); if (tab) w.closeByPerson([tab]); },
  selectTab: (w, { id }) => w.selectTab(w.tabById(id)),
  selectProfile(w, { id }) {
    const tab = w.mixed ? w.activeOf(id) : null;
    if (tab) w.selectTab(tab);
  },
  moveTab(w, { id, index }) {
    const tab = w.tabs.find((t) => t.id === id);
    if (!tab || !Number.isInteger(index)) return;
    w.tabs.splice(w.tabs.indexOf(tab), 1);
    w.tabs.splice(Math.max(0, index), 0, tab);
    w.changed();
  },
  navigate(w, { input }) {
    w.load(w.active, resolveInput(input, w.store.settings.search).url);
    w.focusPage();
    w.changed();
  },
  back: (w) => w.active.wc.navigationHistory.goBack(),
  forward: (w) => w.active.wc.navigationHistory.goForward(),
  reload: (w, { id, hard }) => w.reload(w.tabById(id), { hard }),
  stop: (w) => w.active.wc.stop(),
  home: (w) => w.load(w.active, w.profile.link || w.store.settings.url || NEW_TAB),
  toggleMute(w, { id }) {
    const wc = w.tabById(id)?.wc;
    if (wc) wc.setAudioMuted(!wc.isAudioMuted());
    w.changed();
  },
  findOpen(w) {
    w.find.open = true;
    w.focusUi();
    w.changed();
  },
  find: (w, { text, forward }) => w.findText(String(text ?? ''), forward !== false),
  findClose: (w) => { w.closeFind(); w.focusPage(); },
  zoomIn: (w) => w.zoom(nextZoom(w.active.wc.getZoomFactor(), 1)),
  zoomOut: (w) => w.zoom(nextZoom(w.active.wc.getZoomFactor(), -1)),
  zoomReset: (w) => w.zoom(1),
  openLauncher: (w) => w.onOpenLauncher?.(),
  tabMenu: (w, { id }) => { const tab = w.tabById(id); if (tab) w.popupMenu(w.tabMenu(tab)); },
  appMenu: (w) => w.popupMenu(w.appMenu()),
  // The rest is for our own shortcuts and menus.
  duplicateTab(w, { id }) {
    const tab = w.tabById(id);
    if (tab) w.addTab({ url: w.reopenableUrl(tab), index: w.tabs.indexOf(tab) + 1, profile: w.profileOf(tab), session: w.sessionOf(tab) });
  },
  reopenTab: (w) => w.reopenTab(),
  nextTab: (w) => w.stepTab(1),
  previousTab: (w) => w.stepTab(-1),
  tabNumber: (w, { number }) => w.selectTab(number === 9 ? w.tabs.at(-1) : w.tabs[number - 1]),
  focusAddress: (w) => w.focusAddress(),
  fullscreen(w) {
    if (w.fullscreenTab) w.leaveHtmlFullscreen();
    else w.win.setFullScreen(!w.win.isFullScreen());
  },
  devTools: (w) => w.active.wc.toggleDevTools(),
  closeWindow: (w) => { const keep = w.tabs.filter((t) => w.keepable(t)); if (keep.length) w.closeByPerson(keep); w.close(); },
  batchDone: (w) => w.batch?.done(),
  holdTab(w, { id }) {
    const tab = w.tabById(id);
    if (tab) w.batch?.hold(w.profileOf(tab).id, tab);
  },
};

module.exports = {
  markQuitting,
  BrowserWindowView, CHROME_HEIGHT, NEW_TAB,
  isAllowedUrl, isAllowedFromPage, errorPageUrl, realUrl, nextZoom, shortcutFor, fitBounds, restoredBounds,
};

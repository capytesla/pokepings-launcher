'use strict';
const path = require('node:path');
const os = require('node:os');
const { app, BaseWindow, BrowserWindow, Notification, screen, session, shell, dialog } = require('electron');

if (process.env.POKEPINGS_DATA_DIR) app.setPath('userData', path.resolve(process.env.POKEPINGS_DATA_DIR));
// The portable EXE keeps its data next to itself, so it can live on a USB stick.
else if (process.env.PORTABLE_EXECUTABLE_DIR) app.setPath('userData', path.join(process.env.PORTABLE_EXECUTABLE_DIR, 'PokePings Launcher Data'));

const { Store } = require('./store');
const { WhatsNew } = require('./whatsnew');
const { freeBytes } = require('./memory');
const fs = require('node:fs');
const { BrowserManager } = require('./browser/manager');
const { LaunchController } = require('./launch');
const { SessionKeeper } = require('./session-keeper');
const { QueueHolder } = require('./holder');
const { registerIpc } = require('./ipc');
const { Updates } = require('./updates');
const security = require('./security');
const internalPages = require('./internal-pages');

// Measured with one ordinary page open; only used for the estimate in the launcher.
const MB_PER_BROWSER = 220;

let launcherWindow = null;
let store, manager, launcher, keeper, updates, holder, whatsNew;
let pushTimer = null;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  internalPages.registerScheme();
  security.configureApp(app);
  app.on('second-instance', showLauncher);
  app.whenReady().then(start);
}

function getState() {
  const browsers = {};
  for (const id of manager.openIds()) browsers[id] = manager.status(id);
  const { queued, opening, ...launch } = launcher.state;
  for (const id of queued) browsers[id] ??= { status: 'queued', title: '', tabs: 0, loading: false };
  for (const id of opening) browsers[id] ??= { status: 'opening', title: '', tabs: 0, loading: true };
  for (const id of holder.ids()) browsers[id] ??= holder.status(id);
  const primary = screen.getPrimaryDisplay().id;
  return {
    version: app.getVersion(),
    settings: store.settings,
    links: store.links,
    profiles: store.profiles,
    browsers,
    launch,
    batch: holder.batchState,
    recoverable: keeper.previous ? { count: keeper.previous.count, at: keeper.previous.at } : null,
    wiping: wiping && { total: wiping.total, done: [...wiping.done] },
    update: { ...updates.state, supported: updates.supported },
    whatsNew: whatsNew?.pending ?? null,
    displays: screen.getAllDisplays().map((d, i) => ({
      id: d.id, label: d.label || `Monitor ${i + 1}`, primary: d.id === primary,
      width: Math.round(d.size.width * d.scaleFactor), height: Math.round(d.size.height * d.scaleFactor),
    })),
    memory: {
      totalMB: Math.round(os.totalmem() / 1048576),
      freeMB: Math.round(freeBytes() / 1048576),
      perBrowserMB: MB_PER_BROWSER,
    },
  };
}

function pushState() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (launcherWindow && !launcherWindow.isDestroyed()) launcherWindow.webContents.send('launcher:state', getState());
  }, 50);
}

function showLauncher() {
  if (launcherWindow && !launcherWindow.isDestroyed()) {
    if (launcherWindow.isMinimized()) launcherWindow.restore();
    launcherWindow.show();
    launcherWindow.focus();
    return;
  }
  launcherWindow = new BrowserWindow({
    width: 1120, height: 740, minWidth: 880, minHeight: 600,
    show: false, backgroundColor: '#0b0915', title: 'PokePings Launcher',
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 14, y: 14 } }
      : { titleBarOverlay: { color: '#0b0915', symbolColor: '#a8a3bd', height: 43 } }),
    webPreferences: {
      preload: path.join(__dirname, '../preload/launcher.js'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false,
    },
  });
  launcherWindow.removeMenu();
  // --minimized starts it in the taskbar, for starting with Windows (and for checks on a PC someone is using).
  const minimized = process.argv.includes('--minimized');
  launcherWindow.once('ready-to-show', () => (minimized ? launcherWindow.minimize() : launcherWindow.show()));
  // Windows shutdown can skip before-quit. The session is left unmarked so the browsers are offered again.
  launcherWindow.on('session-end', () => store.flush());
  // Held queues live only in this app. Closing the launcher with no browser left would end them, so it asks first.
  launcherWindow.on('close', (event) => {
    if (!holder?.count || manager.openIds().length) return;
    const answer = dialog.showMessageBoxSync(launcherWindow, {
      type: 'warning', title: 'PokePings Launcher', noLink: true, defaultId: 1, cancelId: 1,
      message: `${holder.count} held ${holder.count === 1 ? 'queue' : 'queues'} will be lost.`,
      detail: 'Held queues only stay alive while the launcher is open.',
      buttons: ['Close and lose them', 'Keep the launcher open'],
    });
    if (answer === 1) event.preventDefault();
    else holder.dropAll();
  });
  launcherWindow.loadFile(path.join(__dirname, '../renderer/launcher/index.html'));
}

// Profiles whose data is being wiped, for the launcher to show progress: { total, done: [ids] }.
let wiping = null;
const WIPE_AT_ONCE = 8;

/**
 * Cookies only, in every browser at once; sign-ins go with them. Held queues are left alone: their page still needs
 * its cookies when the queue lets it in.
 */
async function clearAllCookies() {
  const ids = store.profiles.map((p) => p.id).filter((id) => !holder.isHeld(id));
  await Promise.all(ids.map((id) => session.fromPartition(`persist:pp-${id}`).clearStorageData({ storages: ['cookies'] })));
  return { cleared: ids.length, skipped: store.profiles.length - ids.length };
}

async function clearProfileData(ids) {
  if (!ids.length) return;
  wiping = { total: ids.length, done: [] };
  pushState();
  try {
    // Several at once: one by one, a hundred profiles took about ten seconds.
    let next = 0;
    const worker = async () => {
      while (next < ids.length) {
        const id = ids[next++];
        holder.drop(id);
        if (manager.isOpen(id)) manager.close(id);
        const ses = session.fromPartition(`persist:pp-${id}`);
        await ses.clearStorageData();
        await ses.clearCache();
        security.forgetPermissions?.(ses);
        wiping.done.push(id);
        pushState();
      }
    };
    await Promise.all(Array.from({ length: Math.min(WIPE_AT_ONCE, ids.length) }, worker));
  } finally {
    wiping = null;
    pushState();
  }
}

// Chromium writes cookies to disk only about every 30 s, so a hard kill (End Task, a power cut)
// would bring the windows back signed out. Write them shortly after every change instead.
const cookieSessions = new WeakSet();
function keepCookiesOnDisk(ses) {
  if (cookieSessions.has(ses)) return;
  cookieSessions.add(ses);
  let timer = null;
  ses.cookies.on('changed', () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      ses.cookies.flushStore().catch(() => {});
    }, 500);
  });
}

function start() {
  if (process.platform === 'win32') app.setAppUserModelId('com.pokepings.launcher');
  const existing = fs.existsSync(path.join(app.getPath('userData'), 'launcher.json'));
  store = new Store(app.getPath('userData'));
  store.load();
  whatsNew = new WhatsNew({ dir: app.getPath('userData'), version: app.getVersion(), existing });
  manager = new BrowserManager({
    store,
    prepareSession(ses) {
      security.prepareSession(ses, { getWindow: () => BrowserWindow.getFocusedWindow() ?? undefined });
      keepCookiesOnDisk(ses);
      internalPages.handle(ses, { getLinks: () => store.links, getSearch: () => store.settings.search });
    },
    onOpenLauncher: showLauncher,
  });
  launcher = new LaunchController({ store, manager, screen });
  holder = new QueueHolder({ store, manager, screen });
  launcher.isHeld = (id) => holder.isHeld(id);
  // The launcher hides during a batch run and shows the held queues again once it is over.
  holder.on('finished', () => {
    if (launcherWindow && !launcherWindow.isDestroyed() && launcherWindow.isMinimized()) launcherWindow.showInactive();
  });
  holder.on('near', (id) => {
    if (launcherWindow && !launcherWindow.isDestroyed()) launcherWindow.webContents.send('launcher:turn', id, 'near');
  });
  holder.on('turn', (id) => {
    if (process.platform === 'darwin') app.dock?.bounce('critical');
    if (launcherWindow && !launcherWindow.isDestroyed()) {
      launcherWindow.flashFrame(true);
      launcherWindow.webContents.send('launcher:turn', id);
    }
    // A Windows notification too, for when the launcher is behind other windows. Clicking it opens that queue.
    if (!Notification.isSupported()) return;
    const name = store.profiles.find((p) => p.id === id)?.name ?? 'A browser';
    const note = new Notification({ title: `${name} got let in!`, body: 'Its queue is through. Click to open it.', silent: true });
    note.on('click', () => { holder.show(id).catch(() => manager.focus(id)); });
    note.show();
  });
  keeper = new SessionKeeper({ file: path.join(app.getPath('userData'), 'session.json'), manager, store });
  updates = new Updates({ app, store, shell });

  registerIpc({
    store, manager, launcher, keeper, updates, holder, whatsNew, getState, pushState, clearProfileData, clearAllCookies, shell, dialog,
    getLauncherWindow: () => launcherWindow,
  });
  for (const source of [store, manager, launcher, updates, holder]) source.on(source === manager ? 'changed' : 'change', pushState);
  launcher.on('change', () => {
    if (!launcher.state.active && !holder.count && BaseWindow.getAllWindows().length === 0) app.quit();
  });
  manager.on('closed', pushState);
  for (const e of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(e, pushState);
  setInterval(pushState, 10_000).unref();

  keeper.start();
  showLauncher();
  updates.start();
  // After an update the browsers that were open come back without asking, as they would with "reopen on start".
  if (keeper.previous && (store.settings.restoreOnStart || keeper.reopenRequested)) {
    // The keeper only forgets the old session once the restore has finished, so a crash midway loses nothing.
    keeper.restorePrevious((windows) => launcher.restore(windows)).catch((e) => console.error('Restore failed:', e));
  }
}

// Closing the launcher leaves the browsers alone; the app ends when the last window is gone.
// A launch still running counts as open: the person may close the launcher and the first browsers before the rest arrive.
app.on('window-all-closed', () => {
  if (launcher?.state.active) return;
  // Held queues have no window. If the launcher went while some were held, it comes back to show them.
  if (holder?.count) { showLauncher(); return; }
  app.quit();
});
// A Mac: clicking the Dock icon with no window open brings the launcher back.
app.on('activate', () => { if (manager && BaseWindow.getAllWindows().length === 0) showLauncher(); });
// Quitting (Cmd+Q on a Mac, the app menu, an update) ends held queues too: it asks first, like closing the launcher.
let quitConfirmed = false;
app.on('before-quit', (event) => {
  if (!quitConfirmed && holder?.count) {
    const answer = dialog.showMessageBoxSync(launcherWindow && !launcherWindow.isDestroyed() ? launcherWindow : undefined, {
      type: 'warning', title: 'PokePings Launcher', noLink: true, defaultId: 1, cancelId: 1,
      message: `Quit and lose ${holder.count} held ${holder.count === 1 ? 'queue' : 'queues'}?`,
      detail: 'Held queues only stay alive while the app is running.',
      buttons: ['Quit and lose them', 'Keep the app running'],
    });
    if (answer === 1) { event.preventDefault(); showLauncher(); return; }
    holder.dropAll();
  }
  quitConfirmed = true;
  require('./browser/window').markQuitting();
  if (!keeper) return;
  launcher.cancel();
  store.flush();
  keeper.markClean();
});

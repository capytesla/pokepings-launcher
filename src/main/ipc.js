'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { ipcMain, app, clipboard } = require('electron');
const { resolveLink, isWebUrl } = require('./url');
const { isFile, LAUNCHER_FILE, BROWSER_UI_FILE } = require('./security');

const WEBSITE = 'https://poke-pings.com';
const MAX_URL = 8192;
const MAX_TEXT = 1000;
const MAX_IDS = 100;
const MAX_IMPORT_BYTES = 1024 * 1024;
const CLOSE_TIMEOUT_MS = 5000;
const GENERIC = 'Something went wrong. Please try again.';
const SETUP_FILTERS = [{ name: 'PokePings Launcher setup', extensions: ['json'] }];

/**
 * Thrown for input no button of ours can produce. Modules throw a plain Error whose message is a sentence for the
 * user; see userMessage() for how the two are told apart from bugs.
 */
class Refused extends Error {}
const refuse = (message = 'That request could not be read.') => { throw new Refused(message); };

/* ---- Argument checks: each returns the value or refuses ---- */

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function text(value, max = MAX_TEXT) {
  if (typeof value !== 'string') refuse();
  if (value.length > max) refuse(max === MAX_URL ? 'That link is too long.' : 'That text is too long.');
  return value;
}
const link = (value) => text(value, MAX_URL);

function whole(value, min, max, message) {
  if (!Number.isInteger(value)) refuse();
  if (value < min || value > max) refuse(message);
  return value;
}
const count = (value) => whole(value, 1, 100, 'Choose between 1 and 100 browsers.');

function oneOf(value, values) {
  if (typeof value !== 'string' || !values.includes(value)) refuse();
  return value;
}
const layoutKind = (value) => oneOf(value, ['stack', 'grid', 'cascade', 'tabs']);
const display = (value) => (value === null ? null : whole(value, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER));
const flag = (value) => (typeof value === 'boolean' ? value : refuse());

function id(value) {
  if (typeof value !== 'string' || !/^[a-z0-9]{8,64}$/.test(value)) refuse();
  return value;
}

function ids(value) {
  if (!Array.isArray(value) || value.length > MAX_IDS) refuse();
  return [...new Set(value.map(id))];
}

/** A fresh object with only the listed keys. Unknown keys and anything that is not a plain object are refused. */
function shape(value, rules) {
  if (!isObject(value) || Object.getPrototypeOf(value) !== Object.prototype) refuse();
  if (Object.keys(value).some((key) => !Object.hasOwn(rules, key))) refuse();
  const out = {};
  for (const [key, rule] of Object.entries(rules)) {
    if (Object.hasOwn(value, key) && value[key] !== undefined) out[key] = rule(value[key]);
  }
  return out;
}

const optional = (rule) => (value) => (value === null ? null : rule(value));
const SETTINGS = {
  url: link, count, layout: layoutKind, displayId: display,
  delayMs: (v) => whole(v, 0, 5000, 'The delay must be between 0 and 5000 milliseconds.'),
  restoreOnStart: flag, confirmCloseAll: flag, autoUpdate: flag,
  search: (v) => oneOf(v, ['duckduckgo', 'google', 'bing']),
};
const LAUNCH = { url: link, count, layout: layoutKind, displayId: display };
const PROFILE = { name: text, color: (v) => (/^#[0-9a-f]{6}$/.test(text(v, 7)) ? v : refuse()), link: optional(link), paused: flag };
const LINK = { label: optional(text), url: link };
const BATCH = { url: link, total: count, size: (v) => whole(v, 1, 12, 'Open between 1 and 12 at a time.'), displayId: display, auto: flag };

const tabId = (v) => ((Number.isSafeInteger(v) && v >= 0) || (typeof v === 'string' && /^[\w-]{1,64}$/.test(v)) ? v : refuse());
const TAB = { id: tabId };
const need = (payload, key) => (Object.hasOwn(payload, key) ? payload : refuse());
// Every command the browser UI may send, with the only payload fields that are passed on.
const COMMANDS = {
  newTab: (p) => shape(p, { url: (v) => (isWebUrl(link(v)) ? v : refuse()) }),
  closeTab: (p) => need(shape(p, TAB), 'id'),
  selectTab: (p) => need(shape(p, TAB), 'id'),
  selectProfile: (p) => need(shape(p, TAB), 'id'),
  moveTab: (p) => need(need(shape(p, { id: tabId, index: (v) => whole(v, 0, 10_000) }), 'id'), 'index'),
  navigate: (p) => need(shape(p, { input: link }), 'input'),
  toggleMute: (p) => need(shape(p, TAB), 'id'),
  find: (p) => need(shape(p, { text, forward: flag }), 'text'),
  tabMenu: (p) => need(shape(p, TAB), 'id'),
  holdTab: (p) => need(shape(p, TAB), 'id'),
};
for (const name of ['back', 'forward', 'reload', 'stop', 'home', 'findOpen', 'findClose', 'zoomIn', 'zoomOut', 'zoomReset', 'openLauncher', 'appMenu', 'batchDone']) {
  COMMANDS[name] = () => ({});
}

/* ---- Errors ---- */

// Our modules reject with a plain Error holding a full sentence. Anything else (TypeError, a Node or Electron error
// with a code, a stack of text) is a bug or a system fault whose wording is not for the user.
function userMessage(error) {
  if (error instanceof Refused) return error.message;
  const plain = error instanceof Error && Object.getPrototypeOf(error) === Error.prototype && error.code === undefined;
  const message = plain ? error.message : '';
  return message.length > 0 && message.length <= 300 && !message.includes('\n') && /[.?]$/.test(message) ? message : null;
}

function registerIpc({ store, manager, launcher, keeper, updates, holder, getState, pushState, getLauncherWindow, dialog, shell, clearProfileData, clearAllCookies, whatsNew }) {
  /* ---- Who is calling ---- */

  function fromMainFrameOf(event, file) {
    const frame = event.senderFrame;
    return Boolean(frame) && frame.parent === null && frame === event.sender.mainFrame && isFile(frame.url, file);
  }

  function launcherOnly(event) {
    const window = getLauncherWindow();
    const ok = window && !window.isDestroyed() && event.sender === window.webContents && fromMainFrameOf(event, LAUNCHER_FILE);
    if (!ok) refuse('Not allowed.');
    return window;
  }

  function browserWindowOf(event) {
    const window = fromMainFrameOf(event, BROWSER_UI_FILE) ? manager.commandFor(event.sender) : null;
    return window ?? refuse('Not allowed.');
  }

  function handle(channel, run) {
    ipcMain.handle(channel, async (event, ...args) => {
      try {
        return await run(event, args);
      } catch (error) {
        const message = userMessage(error);
        if (message === null) console.error(`${channel} failed:`, error);
        // Electron prints what a handler throws. A new error keeps the real one out of that line and out of the page.
        throw new Error(message ?? GENERIC);
      }
    });
  }

  /* ---- Helpers ---- */

  const known = (list) => {
    const existing = new Set(store.profiles.map((p) => p.id));
    return list.filter((profileId) => existing.has(profileId));
  };
  const existing = (profileId) => store.profiles.find((p) => p.id === profileId) ?? refuse('That browser no longer exists.');
  const open = (profileId) => (manager.isOpen(existing(profileId).id) ? profileId : refuse('That browser is not open.'));

  function syncOpenProfiles() {
    for (const profile of store.profiles) if (manager.isOpen(profile.id)) manager.updateProfile(profile);
  }

  // A browser that is being opened has to arrive before it can be closed.
  function settled(list) {
    const busy = () => launcher.state.opening.some((profileId) => list.includes(profileId));
    if (!busy()) return Promise.resolve();
    return new Promise((resolve) => {
      const check = () => {
        if (busy()) return;
        launcher.removeListener('change', check);
        resolve();
      };
      launcher.on('change', check);
    });
  }

  async function closed(list) {
    keeper.expectClose?.(list);
    for (const profileId of list) launcher.skip(profileId);
    await settled(list);
    const waiting = list.filter((profileId) => manager.isOpen(profileId));
    await Promise.all(waiting.map((profileId) => manager.close(profileId)));
    const end = Date.now() + CLOSE_TIMEOUT_MS;
    while (waiting.some((profileId) => manager.isOpen(profileId))) {
      if (Date.now() > end) throw new Error('A browser did not close. Close it yourself, then try again.');
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }

  // Closes the browsers and wipes their cookies, logins and cache.
  async function wipe(list) {
    const targets = known(list);
    if (!targets.length) return targets;
    await closed(targets);
    await clearProfileData(targets);
    return targets;
  }

  async function readSetup(file) {
    let handle;
    try {
      handle = await fs.open(file, 'r');
      const info = await handle.stat();
      if (!info.isFile()) throw new Error('That file could not be read.');
      if (info.size > MAX_IMPORT_BYTES) throw new Error('That file is too big to be a PokePings Launcher setup.');
      // Read with a limit of its own: the file can grow after the size was checked.
      const buffer = Buffer.alloc(MAX_IMPORT_BYTES + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > MAX_IMPORT_BYTES) throw new Error('That file is too big to be a PokePings Launcher setup.');
      const utf16 = buffer[0] === 0xff && buffer[1] === 0xfe;
      return JSON.parse(buffer.subarray(0, bytesRead).toString(utf16 ? 'utf16le' : 'utf8').replace(/^\ufeff/, ''));
    } catch (error) {
      if (error instanceof SyntaxError) throw new Error('That file is not a PokePings Launcher setup.');
      if (error.code) {
        console.error('Could not read the setup file:', error);
        throw new Error('That file could not be read.');
      }
      throw error;
    } finally {
      await handle?.close().catch(() => {});
    }
  }

  function sourceUrl() {
    let homepage;
    try { ({ homepage } = require('../../package.json')); } catch { /* handled below */ }
    try {
      const url = new URL(homepage);
      if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
    } catch { /* handled below */ }
    throw new Error('The source code link is not available in this version.');
  }

  /* ---- Launcher: one entry per window.pokepings method ---- */

  const launcherMethods = {
    getState: () => getState(),
    launch: ([options]) => launcher.launch(shape(options, LAUNCH)),
    cancelLaunch: async () => { await launcher.cancel(); },
    saveSettings: ([patch]) => store.updateSettings(shape(patch, SETTINGS)),
    addLink: ([entry]) => store.addLink(shape(entry, LINK)),
    removeLink: ([linkId]) => { store.removeLink(id(linkId)); },

    createProfiles: ([n]) => store.createProfiles(count(n)),
    updateProfile: ([profileId, patch]) => {
      const profile = store.updateProfile(id(profileId), shape(patch, PROFILE));
      if (manager.isOpen(profile.id)) manager.updateProfile(profile);
      return profile;
    },
    removeProfiles: async ([list]) => {
      // Wiped first: if that fails the browsers are still listed and can be removed again.
      const targets = await wipe(ids(list));
      store.removeProfiles(targets);
    },
    reorderProfiles: ([list]) => { store.reorderProfiles(ids(list)); },
    clearProfileData: async ([list]) => { await wipe(ids(list)); },

    openBrowser: async ([profileId]) => { await launcher.openOne(existing(id(profileId)).id); },
    focusBrowser: ([profileId]) => { manager.focus(open(id(profileId))); },
    closeBrowser: ([profileId]) => {
      const target = existing(id(profileId)).id;
      launcher.skip(target);
      if (manager.isOpen(target)) manager.close(target);
    },
    reloadBrowser: ([profileId]) => { manager.reload(open(id(profileId))); },

    startBatch: async ([options]) => {
      const given = shape(options, BATCH);
      if (!given.total || !given.size) refuse();
      // Out of the way while the person solves captchas; it comes back when the run is over.
      const window = getLauncherWindow();
      const hide = window && !window.isDestroyed() && !process.env.POKEPINGS_KEEP_LAUNCHER;
      // Minimized once the first browser is in front. Minimizing first would hand the foreground to whatever program
      // is behind, and Windows then refuses to give it to the browser.
      const onShown = hide ? () => { if (!window.isDestroyed() && !window.isMinimized()) window.minimize(); } : null;
      await holder.start({ ...given, onShown });
    },
    batchDone: async () => { await holder.done(); },
    stopBatch: () => { holder.stop(); },
    clearBatch: () => { holder.clearRun(); },
    holdBrowser: ([profileId]) => {
      if (!holder.hold(open(id(profileId)))) throw new Error('That browser could not be held.');
    },
    showHeld: async ([profileId]) => { await holder.show(existing(id(profileId)).id); },
    dropHeld: ([profileId]) => { holder.drop(id(profileId)); },
    dropAllHeld: () => { holder.dropAll(); },
    clearAllCookies: () => clearAllCookies(),
    copyHeldLink: ([profileId]) => {
      const url = holder.linkOf(id(profileId)) ?? refuse('That queue is no longer held.');
      clipboard.writeText(url);
    },
    openHeldExternal: async ([profileId]) => {
      const url = holder.linkOf(id(profileId)) ?? refuse('That queue is no longer held.');
      if (!isWebUrl(url)) throw new Error('That link cannot be opened in another browser.');
      await shell.openExternal(url);
    },

    closeAll: async () => {
      // Without this a launch that is still running would keep opening browsers behind the ones just closed.
      const cancelling = launcher.cancel();
      await manager.closeAll();
      await cancelling;
      if (manager.openIds().length) await manager.closeAll();
    },
    reloadAll: () => { manager.reloadAll(); },
    navigateAll: ([url]) => { manager.navigateAll(resolveLink(link(url))); },
    focusAll: () => { manager.focusAll(); },
    arrange: ([kind, displayId]) => { launcher.arrange(layoutKind(kind), display(displayId ?? null)); },

    restoreSession: async () => { await keeper.restorePrevious((windows) => launcher.restore(windows)); },
    dismissSession: () => { keeper.discardPrevious(); },
    dismissWhatsNew: () => { whatsNew?.dismiss(); pushState(); },

    exportSetup: async (_args, window) => {
      const { canceled, filePath } = await dialog.showSaveDialog(window, {
        title: 'Export setup', defaultPath: 'pokepings-setup.json', filters: SETUP_FILTERS,
      });
      if (canceled || !filePath) return { cancelled: true };
      try {
        await fs.writeFile(filePath, `${JSON.stringify(store.exportSetup(), null, 2)}\n`);
      } catch (error) {
        console.error('Could not write the setup file:', error);
        throw new Error('The file could not be saved there. Choose another folder.');
      }
      return { cancelled: false, file: path.basename(filePath) };
    },
    importSetup: async (_args, window) => {
      const { canceled, filePaths } = await dialog.showOpenDialog(window, {
        title: 'Import setup', properties: ['openFile'], filters: SETUP_FILTERS,
      });
      if (canceled || !filePaths?.length) return { cancelled: true };
      store.importSetup(await readSetup(filePaths[0]));
      syncOpenProfiles();
      return { cancelled: false, file: path.basename(filePaths[0]) };
    },
    openDataFolder: async () => {
      const problem = await shell.openPath(app.getPath('userData'));
      if (problem) {
        console.error('Could not open the data folder:', problem);
        throw new Error('The data folder could not be opened.');
      }
    },
    checkUpdates: async () => {
      try {
        await updates.check();
      } catch (error) {
        console.error('Update check failed:', error);
        throw new Error('Could not check for updates. Check your internet connection and try again.');
      }
    },
    // The open browsers come back by themselves after the restart.
    installUpdate: () => { updates.install(() => keeper.reopenAfterRestart()); },
    openDownloadPage: async () => { await updates.openDownloadPage(); },
    openExternal: async ([key]) => {
      const target = key === 'website' ? WEBSITE : key === 'source' ? sourceUrl() : refuse();
      await shell.openExternal(target);
    },
  };

  for (const [name, run] of Object.entries(launcherMethods)) {
    handle(`launcher:${name}`, async (event, args) => {
      const window = launcherOnly(event);
      try {
        return await run(args, window);
      } finally {
        if (name !== 'getState') pushState();
      }
    });
  }

  /* ---- Browser UI ---- */

  handle('browser:getState', (event) => browserWindowOf(event).getState());
  handle('browser:command', async (event, [name, payload]) => {
    const window = browserWindowOf(event);
    if (typeof name !== 'string' || !Object.hasOwn(COMMANDS, name)) refuse();
    await window.command(name, COMMANDS[name](payload ?? {}));
  });
}

module.exports = { registerIpc };

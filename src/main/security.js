'use strict';
const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { app, dialog, BaseWindow } = require('electron');

const LAUNCHER_FILE = path.join(__dirname, '../renderer/launcher/index.html');
const BROWSER_UI_FILE = path.join(__dirname, '../renderer/browser/index.html');
const PRODUCT = 'PokePings/1.0';

const ALLOWED = new Set(['fullscreen', 'pointerLock', 'clipboard-sanitized-write']);
const ASK = {
  geolocation: ['location'],
  'geolocation-approximate': ['location'],
  notifications: ['notifications'],
  'clipboard-read': ['clipboard'],
};
const WANTS = {
  camera: 'use your camera',
  microphone: 'use your microphone',
  location: 'know your location',
  notifications: 'show notifications',
  clipboard: 'read what you copied to the clipboard',
};

/** True when a URL is exactly this file of ours, whatever its query or fragment. */
function isFile(url, file) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'file:' || parsed.host) return false;
    const found = path.normalize(fileURLToPath(parsed));
    const wanted = path.normalize(file);
    return process.platform === 'win32' ? found.toLowerCase() === wanted.toLowerCase() : found === wanted;
  } catch {
    return false;
  }
}

function cleanUserAgent(raw) {
  return raw
    .replace(/(\(KHTML, like Gecko\)) .*?(?=Chrome\/)/, '$1 ')
    .replace(/ (?:Electron|PokePings)\/\S+/g, '')
    .replace(/ Safari\//, ` ${PRODUCT} Safari/`);
}

/* ---- App-wide guards ---- */

function guardContents(contents) {
  contents.on('will-attach-webview', (event) => event.preventDefault());
  // The engine replaces this for tabs. Our own pages keep it, so they can never open a window.
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-frame-navigate', (event) => {
    const own = [LAUNCHER_FILE, BROWSER_UI_FILE].find((file) => isFile(contents.getURL(), file));
    if (own && !isFile(event.url, own)) event.preventDefault();
  });
}

// Every session starts like this, the launcher's own one included. prepareSession opens up what websites may have.
function lockSession(session) {
  // Electron fetches spelling dictionaries from a Google server when this is on.
  session.setSpellCheckerEnabled(false);
  session.setPermissionCheckHandler((_contents, permission) => permission === 'clipboard-sanitized-write');
  session.setPermissionRequestHandler((_contents, permission, callback) => callback(permission === 'clipboard-sanitized-write'));
  session.setDevicePermissionHandler(() => false);
}

/** Must run before app 'ready'. */
function configureApp(electronApp) {
  electronApp.enableSandbox();
  electronApp.userAgentFallback = cleanUserAgent(electronApp.userAgentFallback);
  electronApp.on('session-created', lockSession);
  electronApp.on('web-contents-created', (_event, contents) => guardContents(contents));
  // Without this Electron hands the first certificate in the Windows store, with the user's name in it, to any site that asks.
  electronApp.on('select-client-certificate', (event, _contents, _url, _list, callback) => {
    event.preventDefault();
    callback();
  });
  // No 'certificate-error' listener on purpose: Electron then refuses the page.
}

/* ---- Website sessions ---- */

// What an answer is remembered for. null means the page has no identity we could show, so it is never asked about.
function siteOf(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed.origin;
    if (parsed.protocol === 'file:') return `file://${parsed.host}${parsed.pathname}`;
  } catch { /* opaque origin */ }
  return null;
}

function mediaKinds(types = []) {
  return [types.includes('video') && 'camera', types.includes('audio') && 'microphone'].filter(Boolean);
}

// Tabs are views inside a BaseWindow, which Electron does not map back from their web contents.
function windowOf(contents) {
  const holds = (view) => view.webContents === contents || (view.children ?? []).some(holds);
  return BaseWindow.getAllWindows().find((w) => !w.isDestroyed() && (w.webContents === contents || holds(w.contentView)));
}

class Permissions {
  #answers = new Map(); // "kind site top" -> boolean, for this run only
  #pending = new Map(); // same question asked again while its dialog is open
  #last = Promise.resolve(); // one dialog at a time per profile
  #getWindow;

  constructor(getWindow) {
    this.#getWindow = getWindow;
  }

  forget() {
    this.#answers.clear();
  }

  check(_contents, permission, requestingOrigin, details) {
    if (ALLOWED.has(permission)) return true;
    let kinds = Object.hasOwn(ASK, permission) ? ASK[permission] : [];
    if (permission === 'media') {
      kinds = details.mediaType === 'unknown' ? ['camera', 'microphone'] : mediaKinds([details.mediaType]);
    }
    const isLocal = /^file:/.test(requestingOrigin);
    const site = siteOf(isLocal ? details.requestingUrl : requestingOrigin);
    if (!site || !kinds.length) return false;
    const top = details.embeddingOrigin ? siteOf(details.embeddingOrigin) : site;
    return kinds.every((kind) => this.#answers.get(keyOf(kind, site, top)) === true);
  }

  async request(contents, permission, details) {
    if (ALLOWED.has(permission)) return true;
    let kinds = Object.hasOwn(ASK, permission) ? ASK[permission] : [];
    if (permission === 'media') kinds = mediaKinds(details.mediaTypes);
    const site = siteOf(details.securityOrigin && !/^file:/.test(details.securityOrigin) ? details.securityOrigin : details.requestingUrl);
    const top = details.isMainFrame ? site : siteOf(contents.getURL());
    if (!site || !top || !kinds.length) return false;

    const question = keyOf(kinds.join('+'), site, top);
    if (!this.#pending.has(question)) {
      const asking = this.#last.then(() => this.#ask(contents, kinds, site, top));
      this.#last = asking.catch(() => {});
      this.#pending.set(question, asking.finally(() => this.#pending.delete(question)));
    }
    return this.#pending.get(question);
  }

  async #ask(contents, kinds, site, top) {
    const answers = kinds.map((kind) => this.#answers.get(keyOf(kind, site, top)));
    if (answers.includes(false)) return false;
    const open = kinds.filter((_, i) => answers[i] === undefined);
    if (!open.length) return true;
    if (contents.isDestroyed()) return false;

    // The question goes away with the page that asked it.
    const gone = new AbortController();
    const abort = () => gone.abort();
    contents.once('destroyed', abort);
    contents.once('did-navigate', abort);
    let response;
    try {
      const options = {
        type: 'question', title: 'Permission', noLink: true, signal: gone.signal,
        message: `${site} wants to ${open.map((kind) => WANTS[kind]).join(' and ')}.`,
        detail: `${site === top ? '' : `It is shown inside ${top}.\n`}Your answer counts for this browser until you quit PokePings Launcher.`,
        buttons: ['Block', 'Allow'], defaultId: 0, cancelId: 0,
      };
      const parent = windowOf(contents) ?? this.#getWindow?.(contents);
      ({ response } = await (parent ? dialog.showMessageBox(parent, options) : dialog.showMessageBox(options)));
    } finally {
      if (!contents.isDestroyed()) {
        contents.removeListener('destroyed', abort);
        contents.removeListener('did-navigate', abort);
      }
    }
    if (gone.signal.aborted) return false;
    const allowed = response === 1;
    for (const kind of open) this.#answers.set(keyOf(kind, site, top), allowed);
    return allowed;
  }
}

const keyOf = (kind, site, top) => `${kind} ${site} ${top}`;

const prepared = new WeakMap(); // session -> Permissions

/** Rules for a session that shows websites. Calling it again for the same session does nothing. */
function prepareSession(session, { getWindow } = {}) {
  if (prepared.has(session)) return;
  const permissions = new Permissions(getWindow);
  prepared.set(session, permissions);

  lockSession(session);
  session.setUserAgent(cleanUserAgent(session.getUserAgent()));
  session.setPermissionCheckHandler((...args) => permissions.check(...args));
  session.setPermissionRequestHandler((contents, permission, callback, details) => {
    permissions.request(contents, permission, details).catch((error) => {
      console.error('Permission question failed:', error);
      return false;
    }).then(callback);
  });
  // One save dialog at a time per profile, so a page cannot bury the user in dialogs.
  let asking = false;
  session.on('will-download', (_event, item) => {
    if (asking) {
      item.cancel();
      return;
    }
    asking = true;
    const answered = () => { asking = false; };
    item.once('updated', answered);
    item.once('done', answered);
    // No save path is set, so Electron opens the normal save dialog.
    item.setSaveDialogOptions({ defaultPath: path.join(app.getPath('downloads'), path.basename(item.getFilename())) });
  });
}

/** Forgets the permission answers of a session, for when its data is cleared. */
function forgetPermissions(session) {
  prepared.get(session)?.forget();
}

module.exports = { configureApp, prepareSession, forgetPermissions, cleanUserAgent, isFile, LAUNCHER_FILE, BROWSER_UI_FILE };

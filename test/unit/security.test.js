'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');

/* ---- A stand-in for Electron, in place before the module under test loads ---- */

const asked = []; // every permission dialog: { parent, options, answer(response) }
const windows = [];
const electron = {
  app: { getPath: (name) => path.join(os.tmpdir(), `pokepings-${name}`) },
  dialog: {
    showMessageBox(...args) {
      const options = args.at(-1);
      const parent = args.length > 1 ? args[0] : undefined;
      return new Promise((resolve) => {
        const answer = (response) => resolve({ response, checkboxChecked: false });
        options.signal?.addEventListener('abort', () => answer(options.cancelId));
        asked.push({ parent, options, answer });
      });
    },
  },
  BaseWindow: { getAllWindows: () => windows },
};
require.cache[require.resolve('electron')] = { id: 'electron', filename: require.resolve('electron'), loaded: true, exports: electron };

const security = require('../../src/main/security');

const ELECTRON_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) PokePingsLauncher/1.0.0 Chrome/156.0.8078.129 Electron/45.7.0 Safari/537.36';
const CLEAN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.8078.129 PokePings/1.0 Safari/537.36';
const BLOCK = 0;
const ALLOW = 1;

class FakeSession extends EventEmitter {
  userAgent = ELECTRON_UA;
  spellcheck = true;
  sets = 0;
  getUserAgent() { return this.userAgent; }
  setUserAgent(value) { this.userAgent = value; this.sets++; }
  setSpellCheckerEnabled(on) { this.spellcheck = on; }
  setPermissionCheckHandler(fn) { this.check = fn; }
  setPermissionRequestHandler(fn) { this.requestHandler = fn; }
  setDevicePermissionHandler(fn) { this.device = fn; }
  /** Asks like a page would; resolves with the answer the page gets. */
  request(contents, permission, details = {}) {
    return new Promise((resolve) => {
      this.requestHandler(contents, permission, resolve, { isMainFrame: true, requestingUrl: contents.getURL(), ...details });
    });
  }
}

class FakeContents extends EventEmitter {
  destroyed = false;
  constructor(url) { super(); this.url = url; }
  getURL() { return this.url; }
  isDestroyed() { return this.destroyed; }
  setWindowOpenHandler(fn) { this.windowOpen = fn; }
}

function website(url = 'https://shop.example/drop') {
  const session = new FakeSession();
  security.prepareSession(session, {});
  return { session, tab: new FakeContents(url) };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
const media = (...mediaTypes) => ({ mediaTypes, securityOrigin: 'https://shop.example/' });
const top = { isMainFrame: true };

test.beforeEach(() => { asked.length = 0; windows.length = 0; });

/* ---- User agent ---- */

test('the user agent drops Electron and the app name and says PokePings like other Chromium browsers', () => {
  assert.equal(security.cleanUserAgent(ELECTRON_UA), CLEAN_UA);
  assert.equal(security.cleanUserAgent(CLEAN_UA), CLEAN_UA, 'cleaning twice changes nothing');
  assert.equal(security.cleanUserAgent(ELECTRON_UA.replace('PokePingsLauncher/1.0.0', 'pokepings-launcher/1.0.0-beta.2')), CLEAN_UA);
  assert.equal(security.cleanUserAgent(ELECTRON_UA.replace('PokePingsLauncher/1.0.0 ', '')), CLEAN_UA);
  // Honest: the real platform and the real Chromium version stay exactly as Chromium reported them.
  for (const part of ['Windows NT 10.0; Win64; x64', 'Chrome/156.0.8078.129', 'AppleWebKit/537.36', 'Safari/537.36']) assert.ok(CLEAN_UA.includes(part));
});

/* ---- prepareSession ---- */

test('prepareSession sets the session up once', () => {
  const session = new FakeSession();
  security.prepareSession(session, {});
  const { check, requestHandler } = session;
  assert.equal(session.userAgent, CLEAN_UA);
  assert.equal(session.spellcheck, false);
  assert.equal(session.device({ deviceType: 'usb', origin: 'https://shop.example' }), false);
  assert.equal(session.listenerCount('will-download'), 1);

  security.prepareSession(session, {});
  security.prepareSession(session);
  assert.equal(session.sets, 1);
  assert.equal(session.check, check);
  assert.equal(session.requestHandler, requestHandler);
  assert.equal(session.listenerCount('will-download'), 1);
});

test('fullscreen, pointer lock and plain clipboard writes are allowed without asking', async () => {
  const { session, tab } = website();
  for (const permission of ['fullscreen', 'pointerLock', 'clipboard-sanitized-write']) {
    assert.equal(session.check(tab, permission, 'https://shop.example/', top), true);
    assert.equal(session.check(null, permission, '', { isMainFrame: false }), true);
    assert.equal(await session.request(tab, permission), true);
  }
  assert.equal(asked.length, 0);
});

test('everything not on the list is refused without asking', async () => {
  const { session, tab } = website();
  const others = ['ar', 'automatic-fullscreen', 'background-fetch', 'background-sync', 'captured-surface-control', 'deprecated-sync-clipboard-read',
    'display-capture', 'fileSystem', 'hand-tracking', 'hid', 'idle-detection', 'keyboardLock', 'local-fonts', 'local-network', 'local-network-access',
    'loopback-network', 'mediaKeySystem', 'midi', 'midiSysex', 'nfc', 'openExternal', 'payment-handler', 'periodic-background-sync', 'persistent-storage',
    'screen-wake-lock', 'sensors', 'serial', 'smart-card', 'speaker-selection', 'storage-access', 'system-wake-lock', 'top-level-storage-access', 'usb',
    'vr', 'web-app-installation', 'web-printing', 'window-management', 'unknown', 'something-new-in-a-later-chromium', 'constructor', '__proto__', 'toString'];
  for (const permission of others) {
    assert.equal(session.check(tab, permission, 'https://shop.example/', top), false, permission);
    assert.equal(await session.request(tab, permission, media('video')), false, permission);
  }
  assert.equal(asked.length, 0);
});

test('camera, microphone, location, notifications and clipboard reading ask, naming the site', async () => {
  const cases = [
    ['media', media('video'), 'use your camera'],
    ['media', media('audio'), 'use your microphone'],
    ['media', media('video', 'audio'), 'use your camera and use your microphone'],
    ['geolocation', {}, 'know your location'],
    ['notifications', {}, 'show notifications'],
    ['clipboard-read', {}, 'read what you copied to the clipboard'],
  ];
  for (const [permission, details, wording] of cases) {
    const { session, tab } = website();
    const answer = session.request(tab, permission, details);
    await tick();
    assert.equal(asked.length, 1, permission);
    const { options } = asked.pop();
    assert.equal(options.message, `https://shop.example wants to ${wording}.`);
    assert.deepEqual(options.buttons, ['Block', 'Allow']);
    assert.equal(options.defaultId, BLOCK, 'Enter blocks');
    assert.equal(options.cancelId, BLOCK, 'Escape and the close button block');
    asked.length = 0;
    tab.emit('destroyed');
    assert.equal(await answer, false);
  }
});

test('an answer is remembered for the site, in that profile, for the rest of the run', async () => {
  const { session, tab } = website();
  const check = (permission, details = top, origin = 'https://shop.example/') => session.check(tab, permission, origin, details);
  assert.equal(check('notifications'), false, 'nothing is granted before the user said so');

  const first = session.request(tab, 'notifications');
  const same = session.request(tab, 'notifications'); // asked twice before the user answered: one dialog
  await tick();
  assert.equal(asked.length, 1);
  asked[0].answer(ALLOW);
  assert.deepEqual(await Promise.all([first, same]), [true, true]);
  assert.equal(check('notifications'), true);
  assert.equal(await session.request(new FakeContents('https://shop.example/other'), 'notifications'), true, 'another tab of the site, same profile');
  assert.equal(asked.length, 1, 'not asked again');

  // Only what was asked, only that site.
  assert.equal(check('geolocation'), false);
  assert.equal(check('notifications', top, 'https://evil.example/'), false);
  assert.equal(check('notifications', top, 'http://shop.example/'), false);
  assert.equal(check('notifications', top, 'https://shop.example.evil.example/'), false);
  assert.equal(check('notifications', top, 'https://shop.example:8443/'), false);

  // "Block" sticks as well.
  const location = session.request(tab, 'geolocation');
  await tick();
  asked[1].answer(BLOCK);
  assert.equal(await location, false);
  assert.equal(await session.request(tab, 'geolocation'), false);
  assert.equal(await session.request(tab, 'geolocation-approximate'), false);
  assert.equal(asked.length, 2);

  // Another profile knows nothing of it.
  const other = website();
  assert.equal(other.session.check(other.tab, 'notifications', 'https://shop.example/', top), false);
  other.session.request(other.tab, 'notifications');
  await tick();
  assert.equal(asked.length, 3);

  // Clearing a profile's data forgets its answers.
  security.forgetPermissions(session);
  assert.equal(check('notifications'), false);
  security.forgetPermissions(new FakeSession()); // a session that was never prepared
});

test('camera and microphone are separate answers', async () => {
  const { session, tab } = website();
  const check = (mediaType) => session.check(tab, 'media', 'https://shop.example/', { ...top, mediaType });
  const mic = session.request(tab, 'media', media('audio'));
  await tick();
  asked[0].answer(ALLOW);
  assert.equal(await mic, true);
  assert.deepEqual([check('audio'), check('video'), check('unknown')], [true, false, false]);

  const both = session.request(tab, 'media', media('video', 'audio'));
  await tick();
  assert.equal(asked[1].options.message, 'https://shop.example wants to use your camera.', 'only what is not answered yet');
  asked[1].answer(BLOCK);
  assert.equal(await both, false);
  assert.equal(await session.request(tab, 'media', media('video', 'audio')), false);
  assert.equal(await session.request(tab, 'media', media('audio')), true);
  assert.equal(await session.request(tab, 'media', media()), false, 'a media request that names nothing');
  assert.equal(await session.request(tab, 'media', {}), false);
  assert.equal(asked.length, 2);
  assert.deepEqual([check('audio'), check('video'), check('unknown')], [true, false, false]);
});

test('one question at a time per profile', async () => {
  const { session, tab } = website();
  const a = session.request(tab, 'notifications');
  const b = session.request(tab, 'geolocation');
  await tick();
  assert.equal(asked.length, 1);
  asked[0].answer(BLOCK);
  await a;
  await tick();
  assert.equal(asked.length, 2);
  asked[1].answer(ALLOW);
  assert.equal(await b, true);
});

test('a page that leaves or closes takes its question with it, and nothing is remembered', async () => {
  for (const leave of ['did-navigate', 'destroyed']) {
    const { session, tab } = website();
    const answer = session.request(tab, 'media', media('video'));
    await tick();
    assert.ok(asked[0].options.signal instanceof AbortSignal);
    tab.emit(leave);
    assert.equal(await answer, false);
    assert.equal(session.check(tab, 'media', 'https://shop.example/', { ...top, mediaType: 'video' }), false);

    asked.length = 0;
    const again = session.request(new FakeContents('https://shop.example/drop'), 'media', media('video'));
    await tick();
    assert.equal(asked.length, 1, 'the next visit is asked again');
    asked[0].answer(ALLOW);
    assert.equal(await again, true);
  }

  // Already gone when its turn comes.
  const { session, tab } = website();
  tab.destroyed = true;
  assert.equal(await session.request(tab, 'notifications'), false);
});

test('pages without an address the user could judge are never asked about', async () => {
  const { session } = website();
  for (const url of ['about:blank', 'about:srcdoc', 'data:text/html,<h1>hi</h1>', 'blob:null/1234', 'pokepings://newtab/', 'chrome://gpu/', 'javascript:1', '', 'null', 'not a url']) {
    const tab = new FakeContents(url);
    assert.equal(await session.request(tab, 'notifications'), false, url);
    assert.equal(await session.request(tab, 'media', { mediaTypes: ['video'], securityOrigin: url }), false, url);
    assert.equal(session.check(tab, 'notifications', url, { ...top, requestingUrl: url }), false, url);
  }
  assert.equal(asked.length, 0);
  // Malformed details from a compromised renderer do not throw.
  assert.equal(session.check(null, 'media', undefined, {}), false);
  assert.equal(session.check(null, 'notifications', 'https://shop.example/', { embeddingOrigin: 'garbage' }), false);
});

test('a frame from another site gets its own answer, and the dialog says where it is shown', async () => {
  const { session, tab } = website('https://news.example/article');
  const frame = { isMainFrame: false, requestingUrl: 'https://ads.example/frame.html', mediaTypes: ['audio'], securityOrigin: 'https://ads.example/' };
  const answer = session.request(tab, 'media', frame);
  await tick();
  assert.equal(asked[0].options.message, 'https://ads.example wants to use your microphone.');
  assert.match(asked[0].options.detail, /^It is shown inside https:\/\/news\.example\./);
  asked[0].answer(ALLOW);
  assert.equal(await answer, true);

  const check = (embeddingOrigin) => session.check(null, 'media', 'https://ads.example/', { isMainFrame: false, mediaType: 'audio', embeddingOrigin });
  assert.equal(check('https://news.example/'), true);
  assert.equal(check('https://bank.example/'), false, 'not when another site embeds it');
  assert.equal(session.check(tab, 'media', 'https://ads.example/', { ...top, mediaType: 'audio' }), false, 'nor for the site on its own');
  assert.equal(session.check(tab, 'media', 'https://news.example/', { ...top, mediaType: 'audio' }), false, 'nor for the page around it');
});

test('a local file is asked about by its path, and other files do not inherit the answer', async () => {
  const { session } = website();
  const tab = new FakeContents('file:///C:/Users/me/camera-test.html?x=1');
  const answer = session.request(tab, 'media', { mediaTypes: ['video'], securityOrigin: 'file:///' });
  await tick();
  assert.equal(asked[0].options.message, 'file:///C:/Users/me/camera-test.html wants to use your camera.');
  asked[0].answer(ALLOW);
  assert.equal(await answer, true);
  const check = (requestingUrl) => session.check(tab, 'media', 'file:///', { ...top, mediaType: 'video', requestingUrl });
  assert.equal(check('file:///C:/Users/me/camera-test.html'), true);
  assert.equal(check('file:///C:/Users/me/Downloads/evil.html'), false);
  assert.equal(check(undefined), false);
});

test('the question is attached to the browser window that holds the tab', async () => {
  const { session, tab } = website();
  const other = new FakeContents('https://other.example/');
  const view = (webContents, children = []) => ({ webContents, children });
  const window = { isDestroyed: () => false, contentView: view(undefined, [view(new FakeContents('ui')), view(undefined, [view(tab)])]) };
  windows.push({ isDestroyed: () => true, contentView: view(tab) }, { isDestroyed: () => false, contentView: view(other) }, window);
  session.request(tab, 'notifications');
  await tick();
  assert.equal(asked[0].parent, window);

  // A tab no window holds falls back to what the app offers, or to a free-standing dialog.
  const fallback = {};
  const session2 = new FakeSession();
  security.prepareSession(session2, { getWindow: (contents) => (contents instanceof FakeContents ? fallback : null) });
  session2.request(new FakeContents('https://shop.example/'), 'notifications');
  const session3 = new FakeSession();
  security.prepareSession(session3, { getWindow: () => undefined });
  session3.request(new FakeContents('https://shop.example/'), 'notifications');
  await tick();
  assert.equal(asked[1].parent, fallback);
  assert.equal(asked[2].parent, undefined);
});

test('a broken dialog means no', async () => {
  const { session, tab } = website();
  const { showMessageBox } = electron.dialog;
  const realError = console.error;
  const logged = [];
  console.error = (...args) => logged.push(args);
  electron.dialog.showMessageBox = () => Promise.reject(new Error('no display'));
  try {
    assert.equal(await session.request(tab, 'notifications'), false);
    assert.equal(logged.length, 1);
    assert.equal(tab.listenerCount('destroyed') + tab.listenerCount('did-navigate'), 0);
  } finally {
    electron.dialog.showMessageBox = showMessageBox;
    console.error = realError;
  }
  // The next question still gets through.
  const next = session.request(tab, 'notifications');
  await tick();
  asked[0].answer(ALLOW);
  assert.equal(await next, true);
});

test('downloads go through the save dialog, starting in Downloads, with a bare file name', () => {
  const { session } = website();
  const seen = [];
  const item = (name) => Object.assign(new EventEmitter(), {
    getFilename: () => name,
    setSaveDialogOptions: (options) => seen.push(options),
    setSavePath: () => { throw new Error('a save path would skip the dialog'); },
    cancel() { this.cancelled = true; },
  });
  const downloads = electron.app.getPath('downloads');
  for (const name of ['hello.bin', '..\\..\\Windows\\evil.exe', '../../evil.exe', 'C:\\Windows\\evil.exe']) {
    const event = { preventDefault() { throw new Error('downloads are not cancelled'); } };
    const download = item(name);
    session.emit('will-download', event, download, new FakeContents('https://shop.example/'));
    const { defaultPath } = seen.pop();
    assert.equal(path.dirname(defaultPath), downloads, name);
    download.emit('done');
  }
});

test('a page cannot open a second save dialog while one is waiting', () => {
  const { session } = website();
  const make = () => Object.assign(new EventEmitter(), {
    getFilename: () => 'x.bin', setSaveDialogOptions() {}, cancel() { this.cancelled = true; },
  });
  const first = make(), second = make(), third = make();
  const event = { preventDefault() {} };
  session.emit('will-download', event, first, new FakeContents('https://shop.example/'));
  session.emit('will-download', event, second, new FakeContents('https://shop.example/'));
  assert.equal(second.cancelled, true);
  first.emit('updated');
  session.emit('will-download', event, third, new FakeContents('https://shop.example/'));
  assert.equal(third.cancelled, undefined);
});

/* ---- configureApp ---- */

function configuredApp() {
  const app = Object.assign(new EventEmitter(), {
    sandboxed: 0,
    userAgentFallback: ELECTRON_UA,
    enableSandbox() { this.sandboxed++; },
    commandLine: { appendSwitch() { throw new Error('no switch is needed, see the report'); } },
  });
  security.configureApp(app);
  return app;
}

test('configureApp turns the sandbox on for every renderer and cleans the fallback user agent', () => {
  const app = configuredApp();
  assert.equal(app.sandboxed, 1);
  assert.equal(app.userAgentFallback, CLEAN_UA);
  assert.equal(app.listenerCount('certificate-error'), 0, 'no listener: Electron then refuses pages with a bad certificate');
});

test('every session starts locked: no spelling downloads, no permissions, no devices', async () => {
  const app = configuredApp();
  const session = new FakeSession();
  app.emit('session-created', session);
  assert.equal(session.spellcheck, false);
  assert.equal(session.device({}), false);
  const tab = new FakeContents(pathToFileURL(security.LAUNCHER_FILE).href);
  for (const permission of ['media', 'geolocation', 'notifications', 'clipboard-read', 'fullscreen', 'openExternal', 'fileSystem', 'usb']) {
    assert.equal(session.check(tab, permission, 'file:///', top), false, permission);
    assert.equal(await session.request(tab, permission), false, permission);
  }
  assert.equal(session.check(tab, 'clipboard-sanitized-write', 'file:///', top), true);
  assert.equal(asked.length, 0);
});

test('no client certificate is handed to a site', () => {
  const app = configuredApp();
  let prevented = false;
  const picked = [];
  app.emit('select-client-certificate', { preventDefault() { prevented = true; } }, null, 'https://evil.example/', [{ subjectName: 'Real Person' }], (...args) => picked.push(args));
  assert.equal(prevented, true);
  assert.deepEqual(picked, [[]]);
});

test('no webview is attached and no page of ours opens a window', () => {
  const app = configuredApp();
  const contents = new FakeContents('https://shop.example/');
  app.emit('web-contents-created', {}, contents);
  let prevented = false;
  contents.emit('will-attach-webview', { preventDefault() { prevented = true; } }, { nodeIntegration: true, preload: 'C:\\evil.js' }, { src: 'https://evil.example' });
  assert.equal(prevented, true);
  assert.deepEqual(contents.windowOpen({ url: 'https://evil.example/' }), { action: 'deny' });
});

test('the launcher and the toolbar cannot be navigated away from their file; websites navigate freely', () => {
  const app = configuredApp();
  const launcherUrl = pathToFileURL(security.LAUNCHER_FILE).href;
  const uiUrl = pathToFileURL(security.BROWSER_UI_FILE).href;
  const blocked = (current, target, isMainFrame = true) => {
    const contents = new FakeContents(current);
    app.emit('web-contents-created', {}, contents);
    let prevented = false;
    contents.emit('will-frame-navigate', { url: target, isMainFrame, preventDefault() { prevented = true; } });
    return prevented;
  };
  for (const own of [launcherUrl, uiUrl, `${launcherUrl}#settings`, launcherUrl.replace('file:///C:', 'file:///c:')]) {
    for (const target of ['https://evil.example/', 'http://127.0.0.1/', 'file:///C:/Users/me/evil.html', 'pokepings://newtab/', 'javascript:alert(1)',
      'data:text/html,<script>1</script>', 'about:blank', own.split('#')[0].replace('index.html', 'other.html'), launcherUrl.replace('file:///', 'file://evil.example/'),
      `${launcherUrl}/../../../evil.html`, '']) {
      assert.equal(blocked(own, target), true, `${own} -> ${target}`);
      assert.equal(blocked(own, target, false), true, `a frame inside ${own} -> ${target}`);
    }
  }
  assert.equal(blocked(launcherUrl, uiUrl), true, 'not even to our other page');
  assert.equal(blocked(launcherUrl, `${launcherUrl}?again=1#top`), false, 'reloading itself is fine');
  assert.equal(blocked('https://shop.example/', 'https://other.example/'), false);
  assert.equal(blocked('https://shop.example/', 'https://other.example/', false), false);
});

test('isFile matches one exact local file', () => {
  const file = security.LAUNCHER_FILE;
  const url = pathToFileURL(file).href;
  assert.equal(security.isFile(url, file), true);
  assert.equal(security.isFile(`${url}?a=1#b`, file), true);
  for (const other of [undefined, null, 5, {}, '', 'about:blank', url.replace('file:', 'http:'), url.replace('file:///', 'file://server/'),
    `${url}/`, `${url}/../index.html/x`, url.replace('index.html', 'index.htm'), url.replace('index.html', 'index.html%00'),
    url.replace('launcher/index.html', 'launcher%2findex.html'), `${url}x`, `view-source:${url}`, `blob:${url}`]) {
    assert.equal(security.isFile(other, file), false, String(other));
  }
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');

/* ---- A stand-in for Electron, in place before the modules under test load ---- */

const handlers = new Map();
const pageListeners = new Map();
let caller = null; // the IpcMainInvokeEvent the next page call arrives with
const electron = {
  app: { getPath: (name) => path.join(os.tmpdir(), `pokepings-${name}`) },
  ipcMain: {
    handle(channel, fn) {
      if (handlers.has(channel)) throw new Error(`second handler for ${channel}`);
      handlers.set(channel, fn);
    },
  },
  ipcRenderer: {
    // Fails the way Electron does: the handler's error arrives as text behind a prefix.
    async invoke(channel, ...args) {
      const fn = handlers.get(channel);
      try {
        if (!fn) throw new Error(`No handler registered for '${channel}'`);
        return structuredClone(await fn(caller, ...structuredClone(args)));
      } catch (error) {
        throw new Error(`Error invoking remote method '${channel}': ${error}`);
      }
    },
    on(channel, fn) { pageListeners.set(fn, channel); },
    removeListener(_channel, fn) { pageListeners.delete(fn); },
  },
  contextBridge: { exposed: {}, exposeInMainWorld(name, api) { this.exposed[name] = api; } },
  dialog: {},
  BaseWindow: { getAllWindows: () => [] },
};
require.cache[require.resolve('electron')] = { id: 'electron', filename: require.resolve('electron'), loaded: true, exports: electron };

const { registerIpc } = require('../../src/main/ipc');
const { LAUNCHER_FILE, BROWSER_UI_FILE } = require('../../src/main/security');
const { Store } = require('../../src/main/store');
require('../../src/preload/launcher');
require('../../src/preload/browser');
const { pokepings, browserUI } = electron.contextBridge.exposed;

/* ---- The app around the handlers ---- */

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pokepings-ipc-'));
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));

const LAUNCHER_URL = pathToFileURL(LAUNCHER_FILE).href;
const UI_URL = pathToFileURL(BROWSER_UI_FILE).href;
const page = (url) => ({ mainFrame: { parent: null, url } });
/** The event of a call from a page's main frame, or from `frame` when given. */
const from = (contents, frame = contents.mainFrame) => ({ sender: contents, senderFrame: frame });

const calls = [];
const note = (name) => (...args) => { calls.push([name, ...args]); };
const launcherPage = page(LAUNCHER_URL);
const launcherWindow = { webContents: launcherPage, isDestroyed: () => false };
const uiPage = page(UI_URL);
const recordCommand = async (name, payload) => { calls.push(['command', name, payload]); };
const browserWindow = { getState: () => ({ tabs: [], activeId: null }), command: recordCommand };

const store = new Store(path.join(temp, 'data'));
store.load();
const openWindows = new Set();
const manager = {
  isOpen: (id) => openWindows.has(id),
  openIds: () => [...openWindows],
  close: (id) => { calls.push(['close', id]); openWindows.delete(id); },
  closeAll: async () => { calls.push(['closeAll']); openWindows.clear(); },
  focus: note('focus'), reload: note('reload'), reloadAll: note('reloadAll'), focusAll: note('focusAll'),
  navigateAll: note('navigateAll'), updateProfile: note('updateProfile'),
  commandFor: (contents) => (contents === uiPage ? browserWindow : null),
};
const launcher = Object.assign(new EventEmitter(), {
  state: { opening: [] },
  launch: async (options) => { calls.push(['launch', options]); return { opened: [], failed: [], cancelled: false }; },
  cancel: async () => { calls.push(['cancel']); },
  openOne: async (id) => { calls.push(['openOne', id]); },
  skip: () => false,
  arrange: note('arrange'),
  restore: async () => ({ opened: [], failed: [], cancelled: false }),
});
const keeper = {
  restorePrevious: async (restore) => { calls.push(['restorePrevious']); return restore([]); },
  discardPrevious: note('discardPrevious'),
};
const dialog = {
  next: { canceled: true },
  showSaveDialog: async (window, options) => { calls.push(['showSaveDialog', window, options]); return dialog.next; },
  showOpenDialog: async (window, options) => { calls.push(['showOpenDialog', window, options]); return dialog.next; },
};
const shell = {
  openExternal: async (url) => { calls.push(['openExternal', url]); },
  openPath: async (target) => { calls.push(['openPath', target]); return ''; },
};
let pushes = 0;
let wipeFails = false;

registerIpc({
  store, manager, launcher, keeper, dialog, shell,
  getState: () => ({ version: '1.0.0', profiles: store.profiles }),
  pushState: () => { pushes++; },
  getLauncherWindow: () => launcherWindow,
  clearProfileData: async (ids) => {
    if (wipeFails) throw Object.assign(new Error('EBUSY: resource busy, unlink C:\\Users\\someone\\secret'), { code: 'EBUSY' });
    calls.push(['wipe', ids, ids.map((id) => manager.isOpen(id))]);
  },
});

const logged = [];
const realError = console.error;
test.beforeEach(() => {
  caller = from(launcherPage);
  calls.length = 0;
  logged.length = 0;
  console.error = (...args) => { logged.push(args); };
});
test.afterEach(() => { console.error = realError; });

const names = () => calls.map(([name]) => name);
const refused = (promise, message) => assert.rejects(promise, (error) => {
  assert.equal(error.message, message);
  assert.equal(error.constructor, Error);
  return true;
});
const GENERIC = 'Something went wrong. Please try again.';

/* ---- Surface ---- */

test('the preloads expose exactly the contract and nothing of Electron', () => {
  const contract = ['getState', 'onState', 'onTurn', 'launch', 'cancelLaunch', 'saveSettings', 'addLink', 'removeLink', 'createProfiles',
    'updateProfile', 'removeProfiles', 'reorderProfiles', 'clearProfileData', 'openBrowser', 'focusBrowser', 'closeBrowser',
    'reloadBrowser', 'closeAll', 'reloadAll', 'navigateAll', 'focusAll', 'arrange', 'restoreSession', 'dismissSession', 'dismissWhatsNew',
    'exportSetup', 'importSetup', 'openDataFolder', 'openExternal',
    'checkUpdates', 'installUpdate', 'openDownloadPage',
    'startBatch', 'batchDone', 'stopBatch', 'clearBatch', 'holdBrowser', 'showHeld', 'dropHeld', 'dropAllHeld', 'copyHeldLink', 'openHeldExternal', 'clearAllCookies'];
  assert.deepEqual(Object.keys(pokepings).sort(), contract.sort());
  assert.deepEqual(Object.keys(browserUI).sort(), ['command', 'getState', 'onFocusAddress', 'onState']);
  for (const api of [pokepings, browserUI]) for (const value of Object.values(api)) assert.equal(typeof value, 'function');
  assert.deepEqual(Object.keys(electron.contextBridge.exposed), ['pokepings', 'browserUI']);

  const expected = [...contract.filter((n) => n !== 'onState' && n !== 'onTurn').map((n) => `launcher:${n}`), 'browser:getState', 'browser:command'];
  assert.deepEqual([...handlers.keys()].sort(), expected.sort(), 'one handler per method, and no others');
});

test('subscriptions pass on the value only, never the event, and can be undone', () => {
  const seen = [];
  const stop = pokepings.onState((...args) => seen.push(args));
  const stopFocus = browserUI.onFocusAddress((...args) => seen.push(args));
  const event = { sender: { send() {} }, ports: [] };
  for (const [fn, channel] of pageListeners) fn(event, channel === 'launcher:state' ? { version: '1' } : 'ignored');
  assert.deepEqual(seen, [[{ version: '1' }], []]);
  assert.equal(stop(), undefined);
  stopFocus();
  assert.equal(pageListeners.size, 0);
  assert.throws(() => pokepings.onState('alert(1)'), TypeError);
  assert.throws(() => browserUI.onState({}), TypeError);
  assert.equal(pageListeners.size, 0);
});

/* ---- Who may call ---- */

test('launcher calls are refused from anything but the launcher window, main frame, own file', async () => {
  // What the launcher window itself would look like had it somehow ended up on another address.
  const movedTo = async (url, run) => {
    const moved = page(url);
    launcherWindow.webContents = moved;
    try { await run(from(moved)); } finally { launcherWindow.webContents = launcherPage; }
  };
  const everyMethodRefused = async (who, event) => {
    caller = event;
    for (const method of Object.keys(pokepings).filter((n) => n !== 'onState' && n !== 'onTurn')) {
      await refused(pokepings[method]([], {}), 'Not allowed.').catch((e) => { throw new Error(`${who} could call ${method}: ${e.message}`); });
    }
  };
  const before = store.profiles.length;
  const pushed = pushes;

  await everyMethodRefused('a website tab', from(page('https://evil.example/')));
  await everyMethodRefused('a local page', from(page(pathToFileURL(path.join(temp, 'evil.html')).href)));
  await everyMethodRefused('the browser toolbar', from(uiPage));
  await everyMethodRefused('another window showing the launcher file', from(page(LAUNCHER_URL)));
  await everyMethodRefused('a frame inside the launcher', from(launcherPage, { parent: launcherPage.mainFrame, url: LAUNCHER_URL }));
  await everyMethodRefused('a frame that is gone', from(launcherPage, null));
  await everyMethodRefused('a frame object that is not the main frame', from(launcherPage, { parent: null, url: LAUNCHER_URL }));
  for (const url of ['https://evil.example/renderer/launcher/index.html', `${LAUNCHER_URL}/../../../evil.html`, `${LAUNCHER_URL}%2f..%2fevil.html`,
    LAUNCHER_URL.replace('file:///', 'file://evil.example/'), LAUNCHER_URL.replace('launcher/index.html', 'browser/index.html'),
    'about:blank', 'data:text/html,hi', '', 'pokepings://newtab/']) {
    await movedTo(url, (event) => everyMethodRefused(`the launcher window showing ${url}`, event));
  }
  launcherWindow.isDestroyed = () => true;
  await everyMethodRefused('a closed launcher window', from(launcherPage));
  launcherWindow.isDestroyed = () => false;
  launcherWindow.webContents = null;
  await everyMethodRefused('anyone while there is no launcher window', from(launcherPage));
  launcherWindow.webContents = launcherPage;

  assert.deepEqual(calls, []);
  assert.equal(store.profiles.length, before);
  assert.equal(pushes, pushed, 'a refused caller cannot even trigger a state push');
  assert.deepEqual(logged, []);

  // The same file with a query or fragment is still the launcher.
  await movedTo(`${LAUNCHER_URL}?x=1#settings`, async (event) => {
    caller = event;
    assert.equal((await pokepings.getState()).version, '1.0.0');
  });
});

test('browser UI calls are refused unless the manager knows the sender as a toolbar', async () => {
  caller = from(uiPage);
  assert.deepEqual(await browserUI.getState(), { tabs: [], activeId: null });
  await browserUI.command('reload');
  assert.deepEqual(calls, [['command', 'reload', {}]]);

  calls.length = 0;
  const wrong = [
    from(launcherPage),
    from(page(UI_URL)), // the right file, but not a view the manager made
    from(page('https://evil.example/')),
    from(uiPage, { parent: uiPage.mainFrame, url: UI_URL }),
    from(uiPage, { parent: null, url: UI_URL }),
    from(uiPage, null),
  ];
  for (const event of wrong) {
    caller = event;
    await refused(browserUI.getState(), 'Not allowed.');
    await refused(browserUI.command('newTab', { url: 'https://evil.example/' }), 'Not allowed.');
  }
  // A toolbar the manager knows, but showing something else.
  uiPage.mainFrame.url = 'https://evil.example/renderer/browser/index.html';
  caller = from(uiPage);
  await refused(browserUI.command('reload'), 'Not allowed.');
  uiPage.mainFrame.url = UI_URL;
  assert.deepEqual(calls, []);
});

/* ---- Arguments ---- */

test('launch passes checked values only', async () => {
  const result = await pokepings.launch({ url: 'poke-pings.com', count: 3, layout: 'grid', displayId: null });
  assert.deepEqual(result, { opened: [], failed: [], cancelled: false });
  assert.deepEqual(calls, [['launch', { url: 'poke-pings.com', count: 3, layout: 'grid', displayId: null }]]);
  await pokepings.launch({});
  assert.deepEqual(calls[1], ['launch', {}]);

  const hostile = [
    undefined, null, 'https://a.example', 5, [], [{ url: 'a.example' }],
    { url: 5 }, { url: ['https://a.example'] }, { url: { length: 3 } }, { url: 'a'.repeat(8193) },
    { count: 0 }, { count: 101 }, { count: 2.5 }, { count: '5' }, { count: NaN }, { count: Infinity }, { count: -1 }, { count: 1e9 },
    { layout: 'tile' }, { layout: 5 }, { layout: 'constructor' }, { layout: '__proto__' },
    { displayId: '1' }, { displayId: 1.5 }, { displayId: NaN }, { displayId: 2 ** 60 }, { displayId: {} },
    { url: 'a.example', extra: true }, { url: 'a.example', constructor: 1 },
    JSON.parse('{"__proto__": {"count": 5}}'), new Map([['url', 'a.example']]), new Date(),
  ];
  calls.length = 0;
  for (const value of hostile) {
    await assert.rejects(pokepings.launch(value), (e) => e.constructor === Error && e.message.length < 80 && e.message.endsWith('.'), JSON.stringify(value));
  }
  assert.deepEqual(calls, []);
  await refused(pokepings.launch({ count: 101 }), 'Choose between 1 and 100 browsers.');
  await refused(pokepings.launch({ url: 'a'.repeat(8193) }), 'That link is too long.');
});

test('settings, links and profiles: wrong types, ranges and lengths never reach the modules', async () => {
  const before = JSON.stringify([store.settings, store.links, store.profiles]);
  const tries = [
    () => pokepings.saveSettings(), () => pokepings.saveSettings('count=5'), () => pokepings.saveSettings({ count: '5' }),
    () => pokepings.saveSettings({ delayMs: 5001 }), () => pokepings.saveSettings({ delayMs: -1 }), () => pokepings.saveSettings({ restoreOnStart: 'yes' }),
    () => pokepings.saveSettings({ search: 'evil' }), () => pokepings.saveSettings({ search: 'toString' }), () => pokepings.saveSettings({ admin: true }),
    () => pokepings.saveSettings({ url: 'javascript:alert(1)' }), () => pokepings.saveSettings({ url: 'chrome://settings' }),
    () => pokepings.addLink(), () => pokepings.addLink({ url: 5 }), () => pokepings.addLink({ label: 'x'.repeat(1001), url: 'a.example' }),
    () => pokepings.addLink({ label: {}, url: 'a.example' }), () => pokepings.addLink({ label: 'x', url: 'data:text/html,<script>1</script>' }),
    () => pokepings.removeLink(), () => pokepings.removeLink({ id: 'x' }), () => pokepings.removeLink('../../etc'),
    () => pokepings.createProfiles(), () => pokepings.createProfiles(0), () => pokepings.createProfiles(101), () => pokepings.createProfiles('3'), () => pokepings.createProfiles(1.5),
    () => pokepings.updateProfile('abcdefgh'), () => pokepings.updateProfile('ABCDEFGH', {}), () => pokepings.updateProfile('../../../x', {}),
    () => pokepings.updateProfile(null, { name: 'x' }), () => pokepings.updateProfile('abcdefgh', { name: 'x' }),
    () => pokepings.updateProfile('abcdefgh', { color: 'red' }), () => pokepings.updateProfile('abcdefgh', { id: 'zzzzzzzz' }),
    () => pokepings.reorderProfiles('abcdefgh'), () => pokepings.reorderProfiles([1, 2]), () => pokepings.reorderProfiles(Array(101).fill('abcdefgh')),
    () => pokepings.reorderProfiles({ length: 1, 0: 'abcdefgh' }),
    () => pokepings.navigateAll(), () => pokepings.navigateAll(5), () => pokepings.navigateAll('javascript:alert(1)'), () => pokepings.navigateAll('not a link'),
    () => pokepings.arrange(), () => pokepings.arrange('tile', null), () => pokepings.arrange('grid', 'main'), () => pokepings.arrange(['grid']),
    () => pokepings.openBrowser(), () => pokepings.openBrowser('abcdefgh'), () => pokepings.focusBrowser(['abcdefgh']), () => pokepings.closeBrowser(7), () => pokepings.reloadBrowser('a b c d e'),
    () => pokepings.removeProfiles('abcdefgh'), () => pokepings.clearProfileData([{ id: 'abcdefgh' }]), () => pokepings.clearProfileData(['..\\..\\Default']),
    () => pokepings.openExternal(), () => pokepings.openExternal('https://evil.example'), () => pokepings.openExternal(['website']), () => pokepings.openExternal('constructor'),
  ];
  for (const run of tries) {
    await assert.rejects(run(), (e) => e.constructor === Error && /^[A-Z][^\n]{5,120}\.$/.test(e.message) && !/Error|invoking|undefined/.test(e.message), String(run));
  }
  assert.equal(JSON.stringify([store.settings, store.links, store.profiles]), before);
  assert.deepEqual(calls, []);
  assert.deepEqual(logged, [], 'bad input is not an internal error');
});

test('valid calls reach the modules and push state', async () => {
  const pushed = pushes;
  await pokepings.saveSettings({ count: 7, layout: 'grid', displayId: null, delayMs: 0, restoreOnStart: true, confirmCloseAll: false, search: 'bing', url: 'example.com' });
  assert.deepEqual([store.settings.count, store.settings.search, store.settings.url], [7, 'bing', 'https://example.com/']);
  const added = await pokepings.addLink({ label: null, url: 'shop.example/drop' });
  assert.equal(added.url, 'https://shop.example/drop');
  await pokepings.removeLink(added.id);
  assert.ok(!store.links.some((l) => l.id === added.id));

  const [a, b] = await pokepings.createProfiles(2);
  openWindows.add(a.id);
  const renamed = await pokepings.updateProfile(a.id, { name: 'Main', color: '#ff7ac6', link: null, paused: false });
  assert.equal(renamed.name, 'Main');
  assert.equal(calls.find(([n]) => n === 'updateProfile')[1].name, 'Main', 'an open browser gets its new name');
  await pokepings.updateProfile(b.id, { paused: true });
  assert.equal(names().filter((n) => n === 'updateProfile').length, 1, 'a closed one is not touched');
  await pokepings.reorderProfiles([b.id, a.id]);
  assert.deepEqual(store.profiles.map((p) => p.id), [b.id, a.id]);

  calls.length = 0;
  await pokepings.openBrowser(b.id);
  await pokepings.focusBrowser(a.id);
  await pokepings.reloadBrowser(a.id);
  await refused(pokepings.focusBrowser(b.id), 'That browser is not open.');
  await pokepings.navigateAll('example.org/x');
  await pokepings.arrange('cascade', 3);
  await pokepings.arrange('stack');
  await pokepings.reloadAll();
  await pokepings.focusAll();
  await pokepings.cancelLaunch();
  await pokepings.restoreSession();
  await pokepings.dismissSession();
  await pokepings.closeBrowser(a.id);
  assert.deepEqual(calls, [['openOne', b.id], ['focus', a.id], ['reload', a.id], ['navigateAll', 'https://example.org/x'], ['arrange', 'cascade', 3],
    ['arrange', 'stack', null], ['reloadAll'], ['focusAll'], ['cancel'], ['restorePrevious'], ['discardPrevious'], ['close', a.id]]);
  assert.ok(pushes > pushed);

  openWindows.add(a.id);
  calls.length = 0;
  await pokepings.closeAll();
  assert.deepEqual(names(), ['cancel', 'closeAll']);
  assert.equal(await pokepings.cancelLaunch(), undefined);
});

test('clearing and removing browsers closes them first, then wipes, and only for browsers that exist', async () => {
  const [a, b, c] = await pokepings.createProfiles(3);
  openWindows.add(a.id);
  calls.length = 0;
  await pokepings.clearProfileData([a.id, b.id, a.id, 'zzzzzzzz99']);
  assert.deepEqual(calls, [['close', a.id], ['wipe', [a.id, b.id], [false, false]]]);
  assert.ok(store.profiles.some((p) => p.id === a.id), 'clearing keeps the browser');

  // A browser on its way is waited for, then closed.
  calls.length = 0;
  launcher.state.opening = [c.id];
  const removing = pokepings.removeProfiles([c.id]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(calls, [], 'nothing is wiped while the browser is still opening');
  launcher.state.opening = [];
  openWindows.add(c.id);
  launcher.emit('change');
  await removing;
  assert.deepEqual(calls, [['close', c.id], ['wipe', [c.id], [false]]]);
  assert.ok(!store.profiles.some((p) => p.id === c.id));
  assert.equal(launcher.listenerCount('change'), 0);

  // Unknown ids never reach the code that opens a storage partition.
  calls.length = 0;
  await pokepings.removeProfiles(['zzzzzzzz99']);
  await pokepings.clearProfileData([]);
  assert.deepEqual(calls, []);

  // A failed wipe keeps the browser listed and tells the page nothing about the disk.
  wipeFails = true;
  await refused(pokepings.removeProfiles([b.id]), GENERIC);
  wipeFails = false;
  assert.ok(store.profiles.some((p) => p.id === b.id));
  assert.match(String(logged[0][1]), /EBUSY/);

  // A browser that will not close is not wiped under its feet.
  const close = manager.close;
  manager.close = note('close');
  openWindows.add(b.id);
  calls.length = 0;
  await refused(pokepings.clearProfileData([b.id]), 'A browser did not close. Close it yourself, then try again.');
  assert.deepEqual(names(), ['close']);
  manager.close = close;
  openWindows.clear();
});

test('browser commands: only known names, only checked payload fields', async () => {
  caller = from(uiPage);
  const good = [
    ['newTab', {}, {}], ['newTab', undefined, {}], ['newTab', { url: 'https://a.example/' }, { url: 'https://a.example/' }],
    ['closeTab', { id: 4 }, { id: 4 }], ['selectTab', { id: 't-1' }, { id: 't-1' }], ['moveTab', { id: 4, index: 0 }, { id: 4, index: 0 }],
    ['navigate', { input: 'cats and dogs' }, { input: 'cats and dogs' }], ['toggleMute', { id: 0 }, { id: 0 }],
    ['find', { text: 'x', forward: false }, { text: 'x', forward: false }], ['find', { text: '' }, { text: '' }],
    ['back', { anything: 1 }, {}], ['appMenu', null, {}], ['tabMenu', { id: 2 }, { id: 2 }],
  ];
  for (const [name, payload, passed] of good) {
    calls.length = 0;
    assert.equal(await browserUI.command(name, payload), undefined);
    assert.deepEqual(calls, [['command', name, passed]]);
  }
  calls.length = 0;
  const bad = [
    [], [undefined], [5], [['back']], ['quit'], ['constructor'], ['__proto__'], ['hasOwnProperty'], ['eval', 'process.exit()'],
    ['newTab', { url: 'javascript:alert(1)' }], ['newTab', { url: 'chrome://gpu' }], ['newTab', { url: 5 }], ['newTab', 'https://a.example'],
    ['newTab', { url: 'https://a.example', preload: 'C:\\evil.js' }], ['newTab', { url: `https://a.example/${'a'.repeat(9000)}` }],
    ['closeTab', {}], ['closeTab', { id: -1 }], ['closeTab', { id: 1.5 }], ['closeTab', { id: {} }], ['closeTab', { id: 'a b' }], ['closeTab', { id: 'x'.repeat(65) }],
    ['moveTab', { id: 1 }], ['moveTab', { id: 1, index: -1 }], ['moveTab', { id: 1, index: 1e9 }], ['moveTab', { id: 1, index: '0' }],
    ['navigate', {}], ['navigate', { input: 5 }], ['navigate', { input: 'a'.repeat(8193) }], ['navigate', ['a']],
    ['find', { forward: true }], ['find', { text: 'a'.repeat(1001) }], ['find', { text: 'a', forward: 'yes' }],
  ];
  for (const args of bad) {
    await assert.rejects(browserUI.command(...args), (e) => /^That (request could not be read|link is too long|text is too long)\.$/.test(e.message), JSON.stringify(args));
  }
  assert.deepEqual(calls, []);
});

/* ---- Errors ---- */

test('module messages reach the page clean; internal errors are replaced and logged', async () => {
  await refused(pokepings.saveSettings({ url: 'not a link' }), 'That does not look like a link. Try something like poke-pings.com.');
  await refused(pokepings.openBrowser('zzzzzzzz99'), 'That browser no longer exists.');
  assert.deepEqual(logged, []);

  const faults = [
    new TypeError("Cannot read properties of undefined (reading 'webContents')"),
    Object.assign(new Error("ENOENT: no such file or directory, open 'C:\\Users\\someone\\AppData\\x'."), { code: 'ENOENT' }),
    new Error('Object has been destroyed'),
    new Error('first line.\n    at secret (C:\\app\\src\\main\\x.js:1:1).'),
    new RangeError('Maximum call stack size exceeded.'),
    'a string', null, { message: 'Looks friendly.' }, new Error(`${'x'.repeat(400)}.`),
  ];
  for (const fault of faults) {
    logged.length = 0;
    launcher.cancel = async () => { throw fault; };
    await refused(pokepings.cancelLaunch(), GENERIC);
    assert.equal(logged.length, 1);
    assert.equal(logged[0][0], 'launcher:cancelLaunch failed:');
    assert.equal(logged[0][1], fault);
  }
  launcher.cancel = async () => {};

  caller = from(uiPage);
  browserWindow.command = async () => { throw new TypeError('view is null'); };
  await refused(browserUI.command('reload'), GENERIC);
  browserWindow.command = recordCommand;
});

/* ---- Files and links ---- */

test('export writes the setup where the dialog says; cancel changes nothing', async () => {
  dialog.next = { canceled: true };
  assert.deepEqual(await pokepings.exportSetup(), { cancelled: true });
  assert.equal(calls[0][1], launcherWindow, 'the dialog belongs to the launcher window');

  const file = path.join(temp, 'out.json');
  dialog.next = { canceled: false, filePath: file };
  assert.deepEqual(await pokepings.exportSetup('C:\\Windows\\win.ini'), { cancelled: false, file: 'out.json' });
  const written = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(written.app, 'pokepings-launcher');
  assert.ok(!JSON.stringify(written).includes('"id"'), 'no profile ids, so nothing that names stored logins');

  dialog.next = { canceled: false, filePath: path.join(temp, 'missing-folder', 'out.json') };
  await refused(pokepings.exportSetup(), 'The file could not be saved there. Choose another folder.');
});

test('import reads only the file the dialog returned, with a size cap', async () => {
  const write = (name, content) => { const file = path.join(temp, name); fs.writeFileSync(file, content); return file; };
  const tryImport = (file, ...args) => { dialog.next = { canceled: false, filePaths: [file] }; return pokepings.importSetup(...args); };

  dialog.next = { canceled: true, filePaths: [] };
  assert.deepEqual(await pokepings.importSetup(), { cancelled: true });

  const [open] = await pokepings.createProfiles(1);
  await pokepings.updateProfile(open.id, { name: 'Shared name' });
  openWindows.add(open.id);
  calls.length = 0;
  const setup = { links: [{ label: 'Drop', url: 'https://shop.example/drop' }], profiles: [{ name: 'Shared name', color: '#a3e635' }] };
  const good = write('good.json', `\ufeff${JSON.stringify(setup)}`);
  // A path given by the page is ignored.
  assert.deepEqual(await tryImport(good, 'C:\\Windows\\win.ini', { path: 'x' }), { cancelled: false, file: 'good.json' });
  assert.deepEqual(store.links.map((l) => l.url), ['https://shop.example/drop']);
  assert.equal(calls.find(([n]) => n === 'updateProfile')[1].color, '#a3e635', 'open browsers pick up imported colours');
  openWindows.clear();

  const linksBefore = JSON.stringify(store.links);
  const TOO_BIG = 'That file is too big to be a PokePings Launcher setup.';
  const NOT_SETUP = 'That file is not a PokePings Launcher setup.';
  await refused(tryImport(write('big.json', `{"links":[],"pad":"${'x'.repeat(1024 * 1024)}"}`)), TOO_BIG);
  await refused(tryImport(write('broken.json', '{"links": [')), NOT_SETUP);
  await refused(tryImport(write('other.json', '{"hello": "world"}')), NOT_SETUP);
  await refused(tryImport(write('array.json', '[1,2,3]')), NOT_SETUP);
  await refused(tryImport(write('binary.json', Buffer.from([0, 159, 146, 150, 255, 0, 1]))), NOT_SETUP);
  await refused(tryImport(path.join(temp, 'nowhere.json')), 'That file could not be read.');
  await refused(tryImport(temp), 'That file could not be read.');
  assert.equal(JSON.stringify(store.links), linksBefore);

  // Hostile but well-formed: nothing but http, https and file links survives, and Object.prototype is untouched.
  const hostile = write('hostile.json', '{"__proto__":{"polluted":true},"settings":{"url":"javascript:alert(1)","count":1e9,"__proto__":{"polluted":true}},' +
    '"links":[{"label":"x","url":"javascript:alert(1)"},{"label":"ok","url":"https://ok.example/"},{"label":"y","url":"chrome://settings"}],' +
    '"profiles":[{"name":"P","link":"vbscript:x","constructor":{"prototype":{"polluted":true}}}]}');
  await tryImport(hostile);
  assert.deepEqual(store.links.map((l) => l.url), ['https://ok.example/']);
  assert.match(store.settings.url, /^https?:/);
  assert.ok(store.settings.count <= 100);
  assert.equal({}.polluted, undefined);
  assert.ok(store.profiles.every((p) => p.link === null || /^(https?|file):/.test(p.link)));
});

test('openExternal opens the two known links and nothing else; the data folder is fixed', async () => {
  await pokepings.openExternal('website');
  assert.deepEqual(calls, [['openExternal', 'https://poke-pings.com']]);

  calls.length = 0;
  const { homepage } = require('../../package.json');
  if (typeof homepage === 'string' && homepage.startsWith('https://')) {
    await pokepings.openExternal('source');
    assert.deepEqual(calls, [['openExternal', new URL(homepage).href]]);
  } else {
    await refused(pokepings.openExternal('source'), 'The source code link is not available in this version.');
    assert.deepEqual(calls, []);
  }

  calls.length = 0;
  await pokepings.openDataFolder('C:\\Windows\\System32\\cmd.exe');
  assert.deepEqual(calls, [['openPath', electron.app.getPath('userData')]]);
  shell.openPath = async () => 'Failed to open path';
  await refused(pokepings.openDataFolder(), 'The data folder could not be opened.');
});

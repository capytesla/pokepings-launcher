'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { LaunchController } = require('../../src/main/launch');
const { layout } = require('../../src/main/layout');

const MAIN = { x: 0, y: 0, width: 1920, height: 1040 };
const SIDE = { x: 1920, y: 0, width: 2560, height: 1400 };
const A = 'https://a.test/';
const B = 'https://b.test/';

class FakeStore extends EventEmitter {
  settings = { url: A, count: 3, layout: 'stack', displayId: null, delayMs: 300, restoreOnStart: false };
  profiles = [];
  touched = [];
  updateSettings(patch) {
    if (patch.count > 100) throw new Error('You can open up to 100 browsers.');
    this.settings = { ...this.settings, ...patch };
  }
  ensureRunnable(n) {
    const runnable = () => this.profiles.filter((p) => !p.paused);
    while (runnable().length < n) this.add();
    return runnable().slice(0, n);
  }
  add(patch) { this.profiles.push({ id: `p${this.profiles.length}`, link: null, paused: false, ...patch }); }
  touchProfiles(ids) { this.touched.push(...ids); }
}

class FakeManager extends EventEmitter {
  windows = new Map();
  calls = [];
  hold = new Set(); // ids whose window does not appear until the test releases it
  release = new Map();
  broken = new Set();
  isOpen(id) { return this.windows.has(id); }
  openIds() { return [...this.windows.keys()]; }
  async open({ profile, tabs, activeTab, bounds, maximized }) {
    this.calls.push(['open', profile.id, Date.now()]);
    if (this.broken.has(profile.id)) throw new Error('broken');
    if (this.hold.has(profile.id)) await new Promise((resolve) => this.release.set(profile.id, resolve));
    const existing = this.windows.get(profile.id);
    if (existing) existing.tabs.push(...tabs);
    else this.windows.set(profile.id, { tabs, activeTab, place: { ...bounds, maximized } });
  }
  async navigate(id, url) {
    this.calls.push(['navigate', id, url]);
    this.windows.get(id).tabs = [url];
  }
  place(id, place) { this.windows.get(id).place = place; }
  focus(id) { this.calls.push(['focus', id]); }
  close(id) {
    if (this.windows.delete(id)) this.emit('closed', id);
  }
  snapshot() { return [...this.windows].map(([profileId, w]) => ({ profileId, tabs: [...w.tabs] })); }
}

function setup(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const store = new FakeStore();
  const manager = new FakeManager();
  const displays = [{ id: 1, workArea: MAIN }, { id: 2, workArea: SIDE }];
  const screen = { getAllDisplays: () => displays, getPrimaryDisplay: () => displays[0] };
  const launcher = new LaunchController({ store, manager, screen });
  const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };
  const pass = async (ms) => {
    for (let left = ms; left > 0; left -= 50) {
      await settle();
      t.mock.timers.tick(50);
    }
    await settle();
  };
  const opens = () => manager.calls.filter(([what]) => what === 'open').map(([, id]) => id);
  return { store, manager, displays, launcher, pass, settle, opens };
}

test('opens the browsers one by one, delayMs apart, and saves the settings', async (t) => {
  const { store, manager, launcher, pass, opens } = setup(t);
  let changes = 0;
  launcher.on('change', () => changes++);
  const result = launcher.launch({ url: 'https://b.test', count: 3, layout: 'grid', displayId: 2 });
  await pass(50);
  assert.deepEqual(launcher.state, { active: true, done: 1, total: 3, failed: 0, queued: ['p1', 'p2'], opening: [] });
  await pass(200);
  assert.deepEqual(opens(), ['p0']);
  await pass(700);
  assert.deepEqual(await result, { opened: ['p0', 'p1', 'p2'], failed: [], cancelled: false });
  assert.deepEqual(launcher.state, { active: false, done: 3, total: 3, failed: 0, queued: [], opening: [] });
  const times = manager.calls.map(([, , at]) => at);
  assert.ok(times[1] - times[0] >= 300 && times[2] - times[1] >= 300);
  assert.deepEqual([...manager.windows.values()].map((w) => w.place), layout('grid', 3, SIDE));
  assert.deepEqual(manager.windows.get('p0').tabs, [B]);
  assert.equal(store.settings.displayId, 2);
  assert.deepEqual(store.touched, ['p0', 'p1', 'p2']);
  assert.ok(changes >= 8);
});

test('invalid input rejects without disturbing the running launch', async (t) => {
  const { launcher, pass } = setup(t);
  launcher.launch({ count: 3 });
  await pass(50);
  await assert.rejects(launcher.launch({ url: 'not a link' }));
  await assert.rejects(launcher.launch({ count: 500 }), /up to 100/);
  await pass(1000);
  assert.equal(launcher.state.done, 3);
});

test('pressing launch twice joins the running launch', async (t) => {
  const { manager, launcher, pass } = setup(t);
  const first = launcher.launch({ count: 4 });
  await pass(350);
  const second = launcher.launch({ count: 4 });
  await pass(1500);
  assert.deepEqual(await first, await second);
  assert.equal(manager.calls.length, 4, 'nothing opened or navigated twice');
});

test('a different launch replaces the rest, reusing what is open and what is opening', async (t) => {
  const { manager, launcher, pass, opens } = setup(t);
  manager.hold.add('p1');
  const first = launcher.launch({ url: A, count: 10 });
  await pass(400);
  assert.deepEqual(launcher.state.opening, ['p1']);
  const skipped = launcher.launch({ url: A, count: 9 });
  const last = launcher.launch({ url: B, count: 3, layout: 'grid' });
  await pass(500);
  assert.deepEqual(opens(), ['p0', 'p1'], 'waits for the browser on its way');
  manager.hold.clear();
  manager.release.get('p1')();
  await pass(1000);
  assert.equal((await first).cancelled, true);
  assert.deepEqual(await skipped, { opened: [], failed: [], cancelled: true });
  assert.deepEqual((await last).opened.sort(), ['p0', 'p1', 'p2']);
  assert.deepEqual(opens(), ['p0', 'p1', 'p2']);
  assert.deepEqual([...manager.windows.values()].map((w) => w.tabs), [[B], [B], [B]]);
  assert.deepEqual([...manager.windows.values()].map((w) => w.place), layout('grid', 3, MAIN));
});

test('browsers already open are navigated and placed at once', async (t) => {
  const { store, manager, launcher, pass, opens } = setup(t);
  store.ensureRunnable(3);
  manager.windows.set('p2', { tabs: ['https://old.test/'], place: null });
  const result = launcher.launch({ count: 3, layout: 'grid' });
  await pass(50);
  assert.deepEqual(manager.windows.get('p2'), { tabs: [A], place: layout('grid', 3, MAIN)[2] });
  await pass(1000);
  assert.equal((await result).opened.length, 3);
  assert.deepEqual(opens(), ['p0', 'p1']);
});

test('cancel keeps what is open, lets the one on its way finish and opens nothing more', async (t) => {
  const { manager, launcher, pass, opens } = setup(t);
  manager.hold.add('p1');
  const result = launcher.launch({ count: 5 });
  await pass(400);
  let cancelled = false;
  launcher.cancel().then(() => { cancelled = true; });
  await pass(100);
  assert.equal(cancelled, false);
  assert.deepEqual(launcher.state.queued, []);
  manager.hold.clear();
  manager.release.get('p1')();
  await pass(5000);
  assert.equal(cancelled, true);
  assert.deepEqual(await result, { opened: ['p0', 'p1'], failed: [], cancelled: true });
  assert.deepEqual(opens(), ['p0', 'p1']);
  assert.equal(launcher.state.active, false);
  await launcher.cancel();
  launcher.launch({ count: 5 });
  await pass(2000);
  assert.equal(launcher.state.done, 5, 'the same launch works again after a cancel');
});

test('cancel during the pause between two browsers ends at once', async (t) => {
  const { launcher, pass, settle } = setup(t);
  const result = launcher.launch({ count: 5 });
  await pass(100);
  launcher.cancel();
  await settle();
  assert.equal(launcher.state.active, false);
  assert.deepEqual((await result).opened, ['p0']);
});

test('profiles deleted, paused or closed while queued are left out', async (t) => {
  const { store, manager, launcher, pass, opens } = setup(t);
  const result = launcher.launch({ count: 5 });
  await pass(50);
  store.profiles.splice(1, 1);
  store.profiles.find((p) => p.id === 'p2').paused = true;
  assert.equal(launcher.skip('p3'), true);
  assert.equal(launcher.skip('p0'), false);
  await pass(2000);
  assert.deepEqual((await result).opened, ['p0', 'p4']);
  assert.deepEqual(opens(), ['p0', 'p4']);
  assert.deepEqual([launcher.state.done, launcher.state.total], [2, 2]);
  assert.equal(manager.windows.size, 2);
});

test('a profile deleted while its browser opens is closed again', async (t) => {
  const { store, manager, launcher, pass } = setup(t);
  manager.hold.add('p0');
  const result = launcher.launch({ count: 1 });
  await pass(50);
  store.profiles = [];
  manager.release.get('p0')();
  await pass(50);
  assert.equal(manager.windows.size, 0);
  assert.deepEqual(await result, { opened: [], failed: [], cancelled: false });
});

test('a browser that fails or hangs does not stop the others', async (t) => {
  const { manager, launcher, pass } = setup(t);
  t.mock.method(console, 'error', () => {});
  manager.broken.add('p0');
  manager.hold.add('p1');
  const result = launcher.launch({ count: 4 });
  await pass(22_000);
  assert.deepEqual(await result, { opened: ['p2', 'p3'], failed: ['p0', 'p1'], cancelled: false });
  assert.deepEqual([launcher.state.done, launcher.state.failed, launcher.state.active], [2, 2, false]);
});

test('an unplugged monitor falls back to the main one, also in the middle of a launch', async (t) => {
  const { store, manager, displays, launcher, pass } = setup(t);
  launcher.launch({ count: 2, layout: 'grid', displayId: 2 });
  await pass(50);
  displays.pop();
  await pass(500);
  assert.deepEqual(manager.windows.get('p1').place, layout('grid', 2, MAIN)[1]);
  assert.equal(store.settings.displayId, 2, 'the choice is kept for when it is back');
  launcher.launch({ count: 2, displayId: 77 });
  await pass(500);
  assert.deepEqual(manager.windows.get('p0').place, layout('grid', 2, MAIN)[0]);
});

test("a profile's own link wins over the launch link, for new and open browsers", async (t) => {
  const { store, manager, launcher, pass } = setup(t);
  store.add({ link: 'https://own.test/' });
  store.add({ link: 'https://own.test/' });
  manager.windows.set('p1', { tabs: [A], place: null });
  launcher.launch({ url: B, count: 3 });
  await pass(1000);
  assert.deepEqual(['p0', 'p1', 'p2'].map((id) => manager.windows.get(id).tabs[0]), ['https://own.test/', 'https://own.test/', B]);
});

test('openOne opens, focuses, takes a browser out of the queue and never opens one twice', async (t) => {
  const { store, manager, launcher, pass, opens } = setup(t);
  t.mock.method(console, 'error', () => {});
  store.ensureRunnable(4);
  await launcher.openOne('p3');
  await launcher.openOne('p3');
  assert.deepEqual(manager.calls.at(-1), ['focus', 'p3']);
  await assert.rejects(launcher.openOne('gone'), /no longer exists/);

  const result = launcher.launch({ count: 3 });
  await pass(50);
  manager.hold.add('p2');
  const early = [launcher.openOne('p2'), launcher.openOne('p2')];
  assert.deepEqual(launcher.state.opening, ['p2']);
  await pass(500);
  assert.equal(launcher.state.active, true);
  manager.release.get('p2')();
  await Promise.all(early);
  await pass(50);
  assert.deepEqual((await result).opened, ['p0', 'p1', 'p2']);
  assert.deepEqual(opens(), ['p3', 'p0', 'p2', 'p1']);

  manager.broken.add('p0');
  manager.close('p0');
  await assert.rejects(launcher.openOne('p0'), /broken/);
});

test('arrange places open browsers, and the ones still on their way land in the new layout', async (t) => {
  const { manager, launcher, pass } = setup(t);
  manager.hold.add('p1');
  launcher.launch({ count: 4 });
  await pass(400);
  launcher.arrange('grid', 2);
  assert.deepEqual(manager.windows.get('p0').place, layout('grid', 4, SIDE)[0]);
  manager.release.get('p1')();
  await pass(1000);
  assert.deepEqual(['p0', 'p1', 'p2', 'p3'].map((id) => manager.windows.get(id).place), layout('grid', 4, SIDE));
  launcher.arrange();
  assert.ok([...manager.windows.values()].every((w) => w.place.maximized));
});

test('restore brings back tabs and places, and moves windows from lost monitors into view', async (t) => {
  const { store, manager, displays, launcher, pass } = setup(t);
  store.ensureRunnable(5);
  displays.pop();
  store.profiles[0].paused = true;
  const here = { x: 10, y: 10, width: 800, height: 600 };
  const result = launcher.restore([
    { profileId: 'p0', tabs: [A, B], activeTab: 1, bounds: here, maximized: false },
    { profileId: 'p1', tabs: [A], activeTab: 0, bounds: { x: 3000, y: 900, width: 900, height: 700 }, maximized: true },
    { profileId: 'gone', tabs: [A], activeTab: 0, bounds: here, maximized: false },
    { profileId: 'p2', tabs: [], activeTab: 0, bounds: null, maximized: false },
  ]);
  await pass(1000);
  assert.deepEqual(await result, { opened: ['p0', 'p1', 'p2'], failed: [], cancelled: false });
  assert.deepEqual(manager.windows.get('p0'), { tabs: [A, B], activeTab: 1, place: { ...here, maximized: false } });
  const { place } = manager.windows.get('p1');
  assert.ok(place.maximized && place.x >= 0 && place.x + place.width <= 1920 && place.y + place.height <= 1040);
  assert.deepEqual(manager.windows.get('p2').tabs, [A]);
});

test('restore adds only missing tabs to a browser that is already open', async (t) => {
  const { store, manager, launcher, pass, opens } = setup(t);
  store.ensureRunnable(2);
  const bounds = { x: 10, y: 10, width: 800, height: 600 };
  manager.windows.set('p0', { tabs: [B], place: null });
  manager.windows.set('p1', { tabs: [A], place: null });
  launcher.restore(['p0', 'p1'].map((profileId) => ({ profileId, tabs: [A], activeTab: 0, bounds, maximized: false })));
  await pass(500);
  assert.deepEqual(manager.windows.get('p0').tabs, [B, A]);
  assert.deepEqual(manager.windows.get('p1'), { tabs: [A], place: { ...bounds, maximized: false } });
  assert.deepEqual(opens(), ['p0']);
});

test('a restore during a launch is added to it; a launch during a restore stops it and says so', async (t) => {
  const { store, launcher, pass } = setup(t);
  store.ensureRunnable(6);
  const saved = (ids) => ids.map((profileId) => ({ profileId, tabs: [A], activeTab: 0, bounds: null, maximized: false }));
  const launched = launcher.launch({ count: 2 });
  const restored = launcher.restore(saved(['p4', 'p5']));
  assert.equal(launcher.state.total, 4);
  await pass(2000);
  assert.equal((await launched).cancelled, false);
  assert.deepEqual(await restored, { opened: ['p4', 'p5'], failed: [], cancelled: false });

  const stopped = launcher.restore(saved(['p2', 'p3']));
  await pass(50);
  launcher.launch({ count: 2 });
  await pass(1000);
  assert.deepEqual(await stopped, { opened: ['p2'], failed: [], cancelled: true });
});

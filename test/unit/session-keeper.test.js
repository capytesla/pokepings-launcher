'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { SessionKeeper } = require('../../src/main/session-keeper');

class FakeManager extends EventEmitter {
  windows = new Map();
  openIds() { return [...this.windows.keys()]; }
  snapshot() { return structuredClone([...this.windows.values()]); }
  add(id, ...tabs) {
    this.windows.set(id, {
      profileId: id, tabs: tabs.length ? tabs : [`https://${id}.test/`], activeTab: 0,
      bounds: { x: 0, y: 0, width: 900, height: 700 }, maximized: false,
    });
    this.emit('changed', id);
  }
  remove(id) {
    this.windows.delete(id);
    this.emit('closed', id);
  }
  async closeAll() { for (const id of this.openIds()) this.remove(id); }
}

function setup(t, { restoreOnStart = false } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pp-keeper-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'session.json');
  const store = { settings: { restoreOnStart }, profiles: Array.from({ length: 24 }, (_, i) => ({ id: `p${i}` })) };
  let alive = null;
  /** Starts the app again. The run before it just stops existing, as after a kill. */
  const run = () => {
    if (alive) {
      alive.manager.removeAllListeners();
      alive.keeper._write = () => true;
    }
    const manager = new FakeManager();
    const keeper = new SessionKeeper({ file, manager, store });
    keeper.start();
    alive = { manager, keeper };
    return alive;
  };
  const tick = (ms) => t.mock.timers.tick(ms);
  return { file, store, run, tick };
}
const ids = (keeper) => keeper.previous?.windows.map((w) => w.profileId) ?? null;
const onDisk = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

test('first run has nothing to restore', (t) => {
  const { run } = setup(t);
  assert.equal(run().keeper.previous, null);
});

test('24 windows come back after a kill, also when it happens during the launch', (t) => {
  const { run, tick } = setup(t);
  const { manager } = run();
  for (let i = 0; i < 24; i++) {
    manager.add(`p${i}`);
    tick(300);
  }
  const { keeper } = run();
  assert.equal(keeper.previous.count, 24);
  assert.equal(typeof keeper.previous.at, 'number');
  assert.deepEqual(keeper.previous.windows[3], {
    profileId: 'p3', tabs: ['https://p3.test/'], activeTab: 0, bounds: { x: 0, y: 0, width: 900, height: 700 }, maximized: false,
  });
});

test('a new window is on disk at once, other changes within a second even when they never stop', (t) => {
  const { run, tick, file } = setup(t);
  const { manager } = run();
  manager.add('p0');
  assert.equal(onDisk(file).windows.length, 1);
  manager.windows.get('p0').tabs = ['https://moved.test/'];
  for (let i = 0; i < 11; i++) {
    manager.emit('changed', 'p0');
    tick(100);
  }
  assert.deepEqual(onDisk(file).windows[0].tabs, ['https://moved.test/']);
});

test('a moved window is noticed without a manager event', (t) => {
  const { run, tick } = setup(t);
  const { manager } = run();
  manager.add('p0');
  manager.windows.get('p0').bounds.x = 555;
  tick(5000);
  assert.equal(run().keeper.previous.windows[0].bounds.x, 555);
});

test('the previous session survives new windows and more crashes until it is answered', (t) => {
  const { run, tick, file } = setup(t);
  const first = run();
  first.manager.add('p0', 'https://a.test/', 'https://b.test/');
  first.manager.add('p1');

  const second = run();
  tick(10_000);
  assert.deepEqual(ids(second.keeper), ['p0', 'p1']);
  assert.deepEqual(onDisk(file).windows, [], 'the new run starts empty');

  const third = run();
  assert.deepEqual(ids(third.keeper), ['p0', 'p1']);
  third.manager.add('p0', 'https://c.test/');
  third.manager.add('p2');
  assert.deepEqual(ids(third.keeper), ['p0', 'p1'], 'this run is kept apart');

  const fourth = run();
  assert.deepEqual(ids(fourth.keeper), ['p0', 'p1', 'p2']);
  assert.deepEqual(fourth.keeper.previous.windows[0].tabs, ['https://c.test/', 'https://a.test/', 'https://b.test/']);

  fourth.keeper.markClean();
  const fifth = run();
  assert.equal(fifth.keeper.previous.count, 3, 'quitting is not an answer');
  fifth.keeper.discardPrevious();
  assert.equal(fifth.keeper.previous, null);
  assert.equal(run().keeper.previous, null);
});

test('a normal quit is clean; its windows come back only with restoreOnStart', (t) => {
  for (const restoreOnStart of [false, true]) {
    t.mock.timers.reset();
    const { run, tick } = setup(t, { restoreOnStart });
    const { manager, keeper } = run();
    manager.add('p0');
    manager.add('p1');
    tick(5000);
    keeper.markClean();
    manager.remove('p0');
    tick(1500);
    manager.remove('p1');
    tick(1500);
    assert.deepEqual(ids(run().keeper), restoreOnStart ? ['p0', 'p1'] : null);
  }
});

test('a window the user closed stays closed', (t) => {
  const { run, tick } = setup(t);
  const { manager } = run();
  manager.add('p0');
  manager.add('p1');
  manager.remove('p0');
  tick(4000);
  assert.deepEqual(ids(run().keeper), ['p1']);
});

test('close all, then quit straight away, is clean', async (t) => {
  const { run } = setup(t, { restoreOnStart: true });
  const { manager, keeper } = run();
  for (let i = 0; i < 24; i++) manager.add(`p${i}`);
  await manager.closeAll();
  keeper.markClean();
  assert.equal(run().keeper.previous, null);
});

test('close all, then a crash, brings nothing back', async (t) => {
  const { run } = setup(t);
  const { manager } = run();
  for (let i = 0; i < 5; i++) manager.add(`p${i}`);
  await manager.closeAll();
  assert.equal(run().keeper.previous, null);
});

test('close all whose windows report closed afterwards is still meant', async (t) => {
  const { store, file } = setup(t);
  const manager = new FakeManager();
  manager.closeAll = async () => {};
  const keeper = new SessionKeeper({ file, manager, store });
  keeper.start();
  manager.add('p0');
  manager.add('p1');
  await manager.closeAll();
  manager.remove('p0');
  manager.remove('p1');
  keeper.markClean();
  assert.equal(new SessionKeeper({ file, manager, store }).previous, null);
});

test('windows ended all together from outside are kept, with or without the quit that follows', (t) => {
  for (const quits of [true, false]) {
    t.mock.timers.reset();
    const { run, tick } = setup(t);
    const { manager, keeper } = run();
    for (let i = 0; i < 24; i++) manager.add(`p${i}`);
    tick(5000);
    for (let i = 0; i < 24; i++) {
      // The quit can arrive before the last window is reported closed.
      if (quits && i === 23) manager.windows.delete('p23');
      else manager.remove(`p${i}`);
      tick(50);
    }
    if (quits) keeper.markClean();
    assert.equal(run().keeper.previous.count, 24);
  }
});

test('closing the one window of the Tabs layout, then quitting, is a clean exit', (t) => {
  const { run } = setup(t, { restoreOnStart: false });
  const { manager, keeper } = run();
  for (const id of ['p0', 'p1', 'p2']) manager.add(id);
  // All its browsers close in the same moment, which would look like Windows ending the app if counted apart.
  for (const id of ['p0', 'p1', 'p2']) {
    manager.windows.delete(id);
    manager.emit('closed', id, { group: 'shared-1' });
  }
  keeper.markClean();
  assert.equal(run().keeper.previous, null);
});

test('the Tabs layout is remembered for a restore', (t) => {
  const { run, tick } = setup(t);
  const { manager } = run();
  manager.add('p0');
  manager.windows.get('p0').tabbed = true;
  manager.add('p1');
  tick(1500);
  const restored = run().keeper.previous.windows;
  assert.equal(restored.find((w) => w.profileId === 'p0').tabbed, true);
  assert.equal(restored.find((w) => w.profileId === 'p1').tabbed, undefined);
});

test('restarting into an update brings the open browsers back once, without asking', (t) => {
  const { run, tick } = setup(t, { restoreOnStart: false });
  const { manager, keeper } = run();
  manager.add('p0');
  manager.add('p1');
  tick(1500);
  keeper.reopenAfterRestart();
  keeper.markClean();
  const next = run();
  assert.equal(next.keeper.reopenRequested, true);
  assert.deepEqual(ids(next.keeper), ['p0', 'p1']);
  // Only that once: the run after an ordinary quit asks nothing.
  next.keeper.discardPrevious();
  next.keeper.markClean();
  const third = run();
  assert.equal(third.keeper.reopenRequested, false);
  assert.equal(third.keeper.previous, null);
});

test('closing the last windows by hand one after another is a clean exit', (t) => {
  const { run, tick } = setup(t, { restoreOnStart: false });
  const { manager, keeper } = run();
  manager.add('p0');
  manager.add('p1');
  manager.remove('p0');
  tick(800);
  manager.remove('p1');
  keeper.markClean();
  assert.equal(run().keeper.previous, null);
});

test('with reopen on start, browsers closed by hand before quitting come back', (t) => {
  const { run, tick } = setup(t, { restoreOnStart: true });
  const { manager, keeper } = run();
  manager.add('p0');
  manager.add('p1');
  tick(120_000);
  manager.remove('p0');
  tick(3000);
  manager.remove('p1');
  tick(3000);
  keeper.markClean();
  assert.deepEqual(ids(run().keeper).sort(), ['p0', 'p1']);
});

test('with reopen on start, a browser closed long before the others stays closed', (t) => {
  const { run, tick } = setup(t, { restoreOnStart: true });
  const { manager, keeper } = run();
  manager.add('p0');
  manager.add('p1');
  manager.add('p2');
  manager.remove('p0');
  tick(120_000);
  manager.remove('p1');
  tick(2000);
  manager.remove('p2');
  keeper.markClean();
  assert.deepEqual(ids(run().keeper).sort(), ['p1', 'p2']);
});

test('recording resumes when the quit does not happen', (t) => {
  const { run, tick } = setup(t);
  const { manager, keeper } = run();
  manager.add('p0');
  keeper.markClean();
  tick(5000);
  assert.deepEqual(ids(run().keeper), ['p0']);

  const next = run();
  next.keeper.discardPrevious();
  next.keeper.markClean();
  next.manager.add('p1');
  assert.deepEqual(ids(run().keeper), ['p1']);
});

test('restorePrevious keeps the session on disk until the restore is done', async (t) => {
  const { run } = setup(t);
  const first = run();
  for (const id of ['p0', 'p1', 'p2']) first.manager.add(id);

  const second = run();
  second.keeper.restorePrevious(() => new Promise(() => {}));
  assert.equal(second.keeper.previous, null, 'not offered twice');
  second.manager.add('p0');

  const third = run();
  assert.deepEqual(ids(third.keeper), ['p0', 'p1', 'p2']);
  await third.keeper.restorePrevious(async (windows) => {
    for (const w of windows) third.manager.add(w.profileId);
    return { opened: ['p0', 'p1', 'p2'], failed: [], cancelled: false };
  });
  assert.equal(third.keeper.previous, null);
  third.keeper.markClean();
  assert.equal(run().keeper.previous, null);
});

test('what a restore did not open can be restored again', async (t) => {
  const { run } = setup(t);
  const first = run();
  for (const id of ['p0', 'p1', 'p2']) first.manager.add(id);
  const { keeper } = run();
  await keeper.restorePrevious(async () => ({ opened: ['p0', 'p2'], failed: ['p1'], cancelled: false }));
  assert.deepEqual(ids(keeper), ['p1']);
  await assert.rejects(keeper.restorePrevious(async () => { throw new Error('no'); }));
  assert.deepEqual(ids(keeper), ['p1']);
  await keeper.restorePrevious(async () => ({ opened: [], failed: [], cancelled: true }));
  assert.deepEqual(ids(keeper), ['p1']);
  assert.deepEqual(ids(run().keeper), ['p1']);
});

test('deleted profiles are not offered', (t) => {
  const { run, store } = setup(t);
  const { manager } = run();
  manager.add('p0');
  manager.add('p1');
  store.profiles = [{ id: 'p1' }];
  const { keeper } = run();
  assert.equal(keeper.previous.count, 1);
  store.profiles = [];
  assert.equal(keeper.previous, null);
});

test('a damaged or strange file never stops the app', (t) => {
  const { run, file } = setup(t);
  t.mock.method(console, 'error', () => {});
  for (const text of ['', '{"windows":', 'null', '[]', '{"windows":5,"previous":7}']) {
    fs.writeFileSync(file, text);
    assert.equal(run().keeper.previous, null);
  }
  fs.writeFileSync(file, JSON.stringify({
    windows: [null, { profileId: 'p0', tabs: [1, '', 'https://a.test/', 'https://b.test/'], activeTab: 3, bounds: { x: 'a' } }],
  }));
  assert.deepEqual(run().keeper.previous.windows, [
    { profileId: 'p0', tabs: ['https://a.test/', 'https://b.test/'], activeTab: 1, bounds: null, maximized: false },
  ]);
});

test('a failed write is tried again and leaves the old file alone', (t) => {
  const { run, tick, file } = setup(t);
  const { manager } = run();
  manager.add('p0');
  t.mock.method(console, 'error', () => {});
  const rename = t.mock.method(fs, 'renameSync', () => { throw Object.assign(new Error('busy'), { code: 'EPERM' }); });
  manager.add('p1');
  assert.equal(onDisk(file).windows.length, 1);
  rename.mock.restore();
  tick(1000);
  assert.equal(onDisk(file).windows.length, 2);
});

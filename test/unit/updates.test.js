'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Updates, RELEASES_PAGE } = require('../../src/main/updates');

class FakeUpdater extends EventEmitter {
  feed = null;
  checks = 0;
  installed = null;
  next = null; // what the next check finds: null or a version
  setFeedURL(feed) { this.feed = feed; }
  async checkForUpdates() {
    this.checks++;
    this.emit('checking-for-update');
    if (!this.next) { this.emit('update-not-available', {}); return; }
    this.emit('update-available', { version: this.next });
    if (this.autoDownload) {
      this.emit('download-progress', { percent: 50.4 });
      this.emit('update-downloaded', { version: this.next });
    }
  }
  quitAndInstall(silent, runAfter) { this.installed = { silent, runAfter }; }
}

function setup({ packaged = true, portable = false, autoUpdate = true } = {}) {
  const fake = new FakeUpdater();
  const opened = [];
  const updates = new Updates({
    app: { isPackaged: packaged }, store: { settings: { autoUpdate } }, shell: { openExternal: async (u) => opened.push(u) },
    portable, loadUpdater: () => fake,
  });
  return { updates, fake, opened };
}

test('a copy run from source never checks or loads the updater', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let loaded = false;
  const updates = new Updates({ app: { isPackaged: false }, store: { settings: { autoUpdate: true } }, shell: {}, loadUpdater: () => { loaded = true; } });
  updates.start();
  t.mock.timers.tick(24 * 60 * 60_000);
  assert.equal(loaded, false);
  await assert.rejects(updates.check(), /^Error: [A-Z].*\.$/);
});

test('the installed app downloads a new version in the background and restarts into it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setImmediate'] });
  const { updates, fake } = setup();
  fake.next = '9.9.9';
  updates.start();
  t.mock.timers.tick(15_000);
  await Promise.resolve();
  assert.equal(fake.checks, 1);
  assert.deepEqual(fake.feed, { provider: 'github', owner: 'capytesla', repo: 'pokepings-launcher', releaseType: 'release' });
  assert.equal(fake.autoDownload, true);
  assert.equal(fake.autoInstallOnAppQuit, true);
  assert.equal(fake.allowDowngrade, false);
  assert.deepEqual([updates.state.status, updates.state.version, updates.state.percent], ['ready', '9.9.9', 100]);

  let before = 0;
  updates.install(() => { before++; });
  t.mock.timers.runAll();
  assert.equal(before, 1, 'the browsers are told to come back first');
  assert.deepEqual(fake.installed, { silent: true, runAfter: true });
});

test('checks again every four hours, but only while the setting is on', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { updates, fake } = setup();
  updates.start();
  t.mock.timers.tick(15_000);
  assert.equal(fake.checks, 1);
  assert.equal(updates.state.status, 'idle');
  t.mock.timers.tick(4 * 60 * 60_000);
  assert.equal(fake.checks, 2);
  updates.store.settings.autoUpdate = false;
  t.mock.timers.tick(4 * 60 * 60_000);
  assert.equal(fake.checks, 2);
  await updates.check();
  assert.equal(fake.checks, 3, 'Check for updates still works by hand');
});

test('the portable EXE only says a new version is out and links to the download', async () => {
  const { updates, fake, opened } = setup({ portable: true });
  fake.next = '9.9.9';
  await updates.check();
  assert.equal(fake.autoDownload, false);
  assert.equal(fake.autoInstallOnAppQuit, false);
  assert.deepEqual([updates.state.status, updates.state.version], ['available', '9.9.9']);
  assert.throws(() => updates.install(), /^Error: [A-Z].*\.$/);
  await updates.openDownloadPage();
  assert.deepEqual(opened, [RELEASES_PAGE]);
});

test('a failed check is reported once and does not lose a ready update', async () => {
  const { updates, fake } = setup();
  fake.checkForUpdates = async () => { throw new Error('offline'); };
  await assert.rejects(updates.check());
  assert.equal(updates.state.status, 'error');
  updates.set({ status: 'ready', version: '2.0.0' });
  fake.emit('error', new Error('later'));
  assert.equal(updates.state.status, 'ready');
});

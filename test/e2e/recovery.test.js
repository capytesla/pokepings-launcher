'use strict';
const assert = require('node:assert/strict');
const { spawnPlain, scenario, sleep, until, alive, killTree } = require('./helpers/app');
const { refusedPort } = require('./helpers/server');

const SAVED = 2000; // the snapshot is written 1 s after the last change

async function openFive(app, site, { tabs = true } = {}) {
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('launch', { url: site.url('/page/home'), count: 5, layout: 'grid', displayId: null });
  const list = await app.untilBrowsers(5);
  if (tabs) {
    const dead = `http://127.0.0.1:${await refusedPort()}/dead`;
    await app.command(list[0], 'newTab', { url: site.url('/page/a2') });
    await app.command(list[0], 'newTab', { url: site.url('/page/a3') });
    await app.command(list[1], 'newTab', { url: site.url('/page/b2') });
    await app.command(list[2], 'newTab', { url: dead });
    await until('the new tabs', () => app.browsers(), (l) => l.flatMap((b) => b.tabs).length === 9 && l.every((b) => b.tabs.every((t) => t.url && !t.loading)));
    // First browser: look at the middle tab, so the active one is not simply the last.
    const state = await app.uiState(list[0]);
    await app.command(list[0], 'selectTab', { id: state.tabs[1].id });
    await until('the middle tab', () => app.uiState(list[0]), (s) => s.activeId === state.tabs[1].id);
  }
  return app.sessionShape();
}

scenario('hard kill: every window and tab can be brought back', async ({ start, site }) => {
  let app = await start();
  const before = await openFive(app, site);
  assert.deepEqual(Object.values(before).map((b) => b.tabs.length).sort(), [1, 1, 2, 2, 3]);
  const places = Object.fromEntries((await app.browsers()).map((b) => [b.profileId, b.bounds]));
  await sleep(SAVED);
  await app.hardKill();

  app = await start();
  let state = await app.state();
  assert.equal(state.recoverable?.count, 5);
  assert.ok(Math.abs(Date.now() - new Date(state.recoverable.at)) < 120_000, 'says when it happened');
  assert.equal((await app.browsers()).length, 0, 'nothing opens before the user answers');
  await (await app.launcher()).getByRole('button', { name: /restore|reopen|bring back/i }).first().waitFor({ timeout: 5000 });
  await sleep(SAVED);
  await app.hardKill();

  app = await start();
  assert.equal((await app.state()).recoverable?.count, 5, 'a second crash before answering keeps the session');
  await app.call('restoreSession');
  await app.untilBrowsers(5);
  assert.deepEqual(await app.sessionShape(), before);
  for (const b of await app.browsers()) {
    for (const key of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(b.bounds[key] - places[b.profileId][key]) <= 2, `window moved: ${JSON.stringify([b.bounds, places[b.profileId]])}`);
  }
  state = await app.untilState('the offer to go away', (s) => s.recoverable === null);
  await sleep(SAVED);
  await app.hardKill();

  app = await start();
  assert.equal((await app.state()).recoverable?.count, 5, 'the restored windows are protected too');
  await app.call('dismissSession');
  await app.untilState('dismiss to clear it', (s) => s.recoverable === null);
  await app.hardKill();

  app = await start();
  assert.equal((await app.state()).recoverable, null, 'dismissed for good');
});

scenario('hard kill in the middle of a restore loses nothing', async ({ start, site }) => {
  let app = await start();
  await openFive(app, site, { tabs: false });
  await app.call('saveSettings', { delayMs: 1500 });
  await sleep(SAVED);
  await app.hardKill();

  app = await start();
  const restoring = app.call('restoreSession').catch(() => {});
  await until('two restored browsers', () => app.browsers(), (l) => l.length >= 2);
  await sleep(1300);
  const open = (await app.browsers()).length;
  await app.hardKill();
  await restoring;

  app = await start();
  assert.equal((await app.state()).recoverable?.count, 5, `killed with ${open} of 5 restored`);
});

scenario('restore on start brings the windows back without asking', async ({ start, site }) => {
  let app = await start();
  const before = await openFive(app, site, { tabs: false });
  await app.call('saveSettings', { restoreOnStart: true });
  await sleep(SAVED);
  await app.hardKill();
  app = await start();
  await app.untilBrowsers(5);
  assert.deepEqual(await app.sessionShape(), before);
});

scenario('a normal quit is not a crash', async ({ start, site }) => {
  let app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('launch', { url: site.url('/page/quit'), count: 2, layout: 'grid', displayId: null });
  await app.untilBrowsers(2);
  await sleep(SAVED);
  await app.quit();
  app = await start();
  assert.equal((await app.state()).recoverable, null);
});

scenario('Close all is not a crash, even if the app is killed afterwards', async ({ start, site }) => {
  let app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('launch', { url: site.url('/page/all'), count: 3, layout: 'grid', displayId: null });
  await app.untilBrowsers(3);
  await sleep(SAVED);
  await app.call('closeAll');
  await until('no browsers', () => app.browsers(), (l) => l.length === 0);
  assert.deepEqual((await app.state()).browsers, {});
  assert.ok(alive(app.pid), 'the launcher stays');
  await sleep(SAVED);
  await app.hardKill();
  app = await start();
  assert.equal((await app.state()).recoverable, null);
});

scenario('closing the launcher leaves browsers open; closing the last one ends the app cleanly', async ({ start, site }) => {
  let app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('launch', { url: site.url('/page/last'), count: 2, layout: 'grid', displayId: null });
  const list = await app.untilBrowsers(2);
  await sleep(SAVED);
  const close = (ids) => app.main(({ BaseWindow }, wanted) => {
    for (const w of BaseWindow.getAllWindows()) if (wanted ? wanted.includes(w.id) : /launcher\/index\.html/.test(w.webContents?.getURL() ?? '')) w.close();
  }, ids);
  await close(null);
  await sleep(700);
  assert.equal((await app.browsers()).length, 2);
  await close([list[0].id]);
  await until('one browser', () => app.browsers(), (l) => l.length === 1);
  // At a person's pace: closes a few ms apart are how Windows ends a task, and are offered for restore on purpose.
  await sleep(600);
  close([list[1].id]).catch(() => {});
  await app.exited();
  app = await start();
  assert.equal((await app.state()).recoverable, null);
});

scenario('starting it twice shows the running launcher instead of a second app', async ({ start, dataDir }) => {
  const app = await start();
  const second = spawnPlain({ dataDir });
  try {
    await until('the second process to leave', () => second.exitCode !== null, Boolean, 10_000);
  } finally {
    if (second.exitCode === null) killTree(second.pid);
  }
  assert.ok(alive(app.pid));
  const windows = await app.main(({ BaseWindow }) => BaseWindow.getAllWindows().length);
  assert.equal(windows, 1);
});

scenario('a hard kill does not log the browsers out', async ({ start, site }) => {
  const url = site.url('/visit/login');
  const visitor = async (app) => {
    await app.call('saveSettings', { delayMs: 0 });
    await app.call('launch', { url, count: 1, layout: 'grid', displayId: null });
    const [browser] = await app.untilBrowsers(1);
    return app.js(browser.tabs[0].wc, 'document.querySelector("#visitor").textContent');
  };
  let app = await start();
  const before = await visitor(app);
  await sleep(5000); // long enough to have typed a password and looked at the page
  await app.hardKill();
  app = await start();
  assert.equal(await visitor(app), before, 'the cookie set before the crash is gone');
});

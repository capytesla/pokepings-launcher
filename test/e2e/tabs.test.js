'use strict';
const assert = require('node:assert/strict');
const { scenario, sleep, until } = require('./helpers/app');

const SAVED = 2000; // the snapshot is written 1 s after the last change
const partition = (tab) => /[\\/]pp-([^\\/]+)[\\/]?$/.exec(tab.storage)?.[1] ?? null;
const loaded = (b) => b.tabs.length && b.tabs.every((t) => t.url && !t.loading);
const oneWindow = (app, tabs) => until(`one window with ${tabs} loaded tabs`, () => app.browsers(),
  (l) => l.length === 1 && l[0].visible && l[0].tabs.length === tabs && loaded(l[0]));

scenario('tabs layout: one window, every tab its own browser with its own cookies', async ({ start, site }) => {
  const url = site.url('/visit/home');
  let app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('launch', { url, count: 4, layout: 'tabs', displayId: null });
  let [win] = await oneWindow(app, 4);

  const profiles = win.tabs.map(partition);
  assert.equal(new Set(profiles).size, 4, 'four tabs, four profiles');
  const jars = await Promise.all(win.tabs.map((t) => app.js(t.wc, 'document.querySelector("#visitor")?.textContent')));
  assert.equal(new Set(jars).size, 4, 'four cookie jars');

  let state = await app.state();
  assert.deepEqual(Object.keys(state.browsers).sort(), [...profiles].sort(), 'the launcher sees four browsers');
  assert.ok(Object.values(state.browsers).every((b) => b.status === 'open' && b.tabs === 1));
  const ui = await app.uiState(win);
  assert.equal(ui.mixed, true);
  assert.deepEqual(ui.tabs.map((t) => t.profile.id), profiles, 'each tab says which browser it is');

  // A new tab belongs to the browser of the tab it was opened from.
  await app.command(win, 'selectTab', { id: ui.tabs[1].id });
  await app.command(win, 'newTab', { url: site.url('/page/extra') });
  [win] = await oneWindow(app, 5);
  const extra = win.tabs.find((t) => t.url === site.url('/page/extra'));
  assert.equal(partition(extra), profiles[1]);
  assert.equal((await app.state()).browsers[profiles[1]].tabs, 2);

  // Closing one browser closes its tabs only.
  await app.call('closeBrowser', profiles[0]);
  [win] = await oneWindow(app, 4);
  state = await app.untilState('three browsers', (s) => Object.keys(s.browsers).length === 3);
  assert.ok(!(profiles[0] in state.browsers));
  assert.ok(!win.tabs.map(partition).includes(profiles[0]));

  // A hard kill brings the same three back, still as tabs of one window. (A browser closed moments before a
  // kill is kept for 2 s, in case the kill was what closed it.)
  await sleep(SAVED + 2000);
  await app.hardKill();
  app = await start();
  state = await app.state();
  assert.equal(state.recoverable?.count, 3);
  await app.call('restoreSession');
  [win] = await oneWindow(app, 4);
  assert.deepEqual(new Set(win.tabs.map(partition)), new Set(profiles.slice(1)));
  const again = await Promise.all(win.tabs.filter((t) => t.url === url).map((t) => app.js(t.wc, 'document.querySelector("#visitor")?.textContent')));
  for (const jar of again) assert.ok(jars.includes(jar), 'kept their cookies');
});

scenario('tabs layout: closing the window is one close, not a crash', async ({ start, site }) => {
  let app = await start();
  await app.call('saveSettings', { delayMs: 0, restoreOnStart: false });
  await app.call('launch', { url: site.url('/page/home'), count: 3, layout: 'tabs', displayId: null });
  const [win] = await oneWindow(app, 3);
  await sleep(SAVED);
  await app.main(({ BaseWindow }, [id]) => BaseWindow.fromId(id).close(), [win.id]);
  await app.untilState('no browsers', (s) => Object.keys(s.browsers).length === 0);
  await sleep(SAVED);
  await app.quit();
  app = await start();
  assert.equal((await app.state()).recoverable, null, 'closing the window on purpose offers nothing back');
});

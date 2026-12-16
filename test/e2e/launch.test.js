'use strict';
const assert = require('node:assert/strict');
const { scenario, sleep, until } = require('./helpers/app');

const visitors = async (app, n) => {
  const jars = {};
  for (const b of await app.untilBrowsers(n)) jars[b.profileId] = await app.js(b.tabs[0].wc, 'document.querySelector("#visitor")?.textContent');
  return jars;
};
const unique = (list) => new Set(list).size;
const overlap = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x))
  * Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
const inside = (b, area, slack = 2) => b.x >= area.x - slack && b.y >= area.y - slack
  && b.x + b.width <= area.x + area.width + slack && b.y + b.height <= area.y + area.height + slack;
const workArea = (app) => app.main(({ screen }) => screen.getPrimaryDisplay().workArea);

scenario('launch 6 on a link: six windows, separate cookies, still there after a restart', async ({ start, site }) => {
  const url = site.url('/visit/home');
  let app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('launch', { url, count: 6, layout: 'grid', displayId: null });
  const first = await visitors(app, 6);
  assert.equal(Object.keys(first).length, 6, 'six different profiles');
  assert.equal(unique(Object.values(first)), 6, 'six different cookie jars');
  for (const b of await app.browsers()) assert.deepEqual(b.tabs.map((t) => t.url), [url]);
  const state = await app.state();
  assert.equal(state.profiles.length, 6);
  assert.deepEqual(Object.values(state.browsers).map((b) => b.status), Array(6).fill('open'));
  assert.equal(state.launch.active, false);
  assert.equal(state.launch.failed, 0);
  assert.equal(state.settings.url, url, 'the launch is remembered');
  await app.quit();

  app = await start();
  assert.equal((await app.state()).settings.count, 6);
  await app.call('launch', { url, count: 6, layout: 'grid', displayId: null });
  assert.deepEqual(await visitors(app, 6), first, 'each profile kept its own cookie');
  for (const b of await app.browsers()) {
    assert.equal(await app.js(b.tabs[0].wc, 'document.querySelector("#seen").textContent'), first[b.profileId], 'the cookie was sent on the first request');
  }
});

scenario('launching from the launcher window: link, number, button', async ({ start, site }) => {
  const app = await start();
  const page = await app.launcher();
  await page.getByRole('textbox', { name: 'Link', exact: true }).fill(site.url('/page/ui'));
  await page.getByRole('spinbutton').first().fill('2');
  await page.getByRole('button', { name: /^(launch|open)\b/i }).first().click();
  // Tabs is the default: one window, a browser per tab, each with its own storage.
  const loaded = (list) => list.length === 1 && list[0].tabs.length === 2 && list[0].tabs.every((t) => !t.loading && t.url === site.url('/page/ui'));
  await until('one window with 2 loaded tabs', () => app.browsers(), loaded, 25_000);
  await sleep(500);
  const [window] = await app.browsers();
  assert.equal((await app.browsers()).length, 1);
  assert.equal(new Set(window.tabs.map((t) => t.storage)).size, 2, 'each tab is a browser of its own');
});

scenario('grid, stack and cascade on the real work area', async ({ start, site }) => {
  const app = await start();
  const area = await workArea(app);
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('launch', { url: site.url('/page/layout'), count: 4, layout: 'grid', displayId: null });
  const boxes = async () => (await app.untilBrowsers(4)).map((b) => b.bounds);

  const checkGrid = (list) => {
    for (const b of list) assert.ok(inside(b, area), `${JSON.stringify(b)} is outside ${JSON.stringify(area)}`);
    for (const [i, a] of list.entries()) for (const b of list.slice(i + 1)) assert.ok(overlap(a, b) <= 2 * Math.max(a.width, a.height), `${JSON.stringify(a)} overlaps ${JSON.stringify(b)}`);
    const covered = list.reduce((sum, b) => sum + b.width * b.height, 0) / (area.width * area.height);
    assert.ok(covered > 0.97, `the grid covers only ${Math.round(covered * 100)}% of the work area`);
  };
  checkGrid(await boxes());

  await app.call('arrange', 'stack', null);
  const stacked = await until('all four maximized', () => app.browsers(), (l) => l.length === 4 && l.every((b) => b.maximized));
  for (const b of stacked) {
    assert.ok(inside(b.bounds, area, 16), `${JSON.stringify(b.bounds)} is not on the main monitor`);
    assert.ok(b.bounds.width >= area.width - 2 && b.bounds.height >= area.height - 2, 'fills the work area');
  }

  await sleep(500);
  await app.call('arrange', 'cascade', null);
  await until('none maximized', async () => (await app.browsers()).map((b) => ({ maximized: b.maximized, ...b.bounds })), (l) => l.every((b) => !b.maximized));
  await sleep(300);
  const byProfile = new Map((await app.browsers()).map((b) => [b.profileId, b.bounds]));
  const order = (await app.state()).profiles.map((p) => byProfile.get(p.id));
  for (const b of order) assert.ok(inside(b, area), `${JSON.stringify(b)} is outside ${JSON.stringify(area)}`);
  for (let i = 1; i < order.length; i++) {
    assert.ok(order[i].x > order[i - 1].x && order[i].y > order[i - 1].y, `window ${i + 1} is not a step down and right: ${JSON.stringify(order)}`);
  }

  await app.call('arrange', 'grid', null);
  await sleep(500);
  checkGrid(await boxes());
  // The page must sit under our toolbar and fill the rest of the window.
  for (const b of await app.browsers()) {
    const tab = b.tabs.find((t) => t.visible);
    assert.equal(tab.bounds.y, 84);
    assert.ok(Math.abs(tab.bounds.width - b.bounds.width) <= 16 && Math.abs(tab.bounds.height + 84 - b.bounds.height) <= 16, JSON.stringify([tab.bounds, b.bounds]));
  }
});

scenario('changing the layout twice in a row ends in the second layout', async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('launch', { url: site.url('/page/twice'), count: 4, layout: 'grid', displayId: null });
  await app.untilBrowsers(4);
  await app.call('arrange', 'stack', null);
  await app.call('arrange', 'cascade', null);
  await sleep(1500);
  assert.deepEqual((await app.browsers()).map((b) => b.maximized), Array(4).fill(false));
});

scenario('cancel midway, then launch again without duplicates', async ({ start, site }) => {
  const url = site.url('/visit/cancel');
  const app = await start();
  await app.call('saveSettings', { delayMs: 800 });
  const launching = app.call('launch', { url, count: 6, layout: 'grid', displayId: null }).catch((e) => e);
  await until('two browsers', () => app.browsers(), (l) => l.length >= 2);
  await app.call('cancelLaunch');
  await launching;
  await app.untilState('the launch to stop', (s) => !s.launch.active);
  const stopped = (await app.browsers()).length;
  assert.ok(stopped >= 2 && stopped < 6, `${stopped} open after cancelling`);
  await sleep(2000);
  assert.equal((await app.browsers()).length, stopped, 'nothing opens after cancelling');
  const state = await app.state();
  assert.ok(Object.values(state.browsers).every((b) => b.status === 'open'), `left over: ${JSON.stringify(state.browsers)}`);

  await app.call('saveSettings', { delayMs: 0 });
  const next = site.url('/visit/second');
  // Two presses in a row must not double anything either.
  await Promise.allSettled([
    app.call('launch', { url: next, count: 6, layout: 'grid', displayId: null }),
    app.call('launch', { url: next, count: 6, layout: 'grid', displayId: null }),
  ]);
  await app.untilState('the launch to finish', (s) => !s.launch.active);
  await sleep(500);
  const list = await app.untilBrowsers(6);
  assert.equal(unique(list.map((b) => b.profileId)), 6);
  assert.deepEqual(list.map((b) => b.tabs.map((t) => t.url)), Array(6).fill([next]), 'open browsers moved to the new link, no extra tabs');
  assert.equal((await app.state()).profiles.length, 6);
});

scenario('own link, paused profile, clearing and deleting a profile', async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('createProfiles', 4);
  const [a, b, c, d] = (await app.state()).profiles.map((p) => p.id);
  const own = site.url('/visit/own');
  const shared = site.url('/visit/shared');
  await app.call('updateProfile', b, { link: own });
  await app.call('updateProfile', c, { paused: true });
  await app.call('launch', { url: shared, count: 3, layout: 'grid', displayId: null });
  const jars = await visitors(app, 3);
  assert.deepEqual(Object.keys(jars).sort(), [a, b, d].sort(), 'the paused profile stays closed');
  const urls = Object.fromEntries((await app.browsers()).map((x) => [x.profileId, x.tabs[0].url]));
  assert.deepEqual(urls, { [a]: shared, [b]: own, [d]: shared });

  const cookies = (id) => app.main(({ session }, p) => session.fromPartition(`persist:pp-${p}`).cookies.get({}).then((l) => l.length), id);
  assert.equal(await cookies(a), 1);
  await app.call('removeProfiles', [a]);
  await until('its browser to close', () => app.browsers(), (l) => l.length === 2 && !l.some((x) => x.profileId === a));
  assert.ok(!(await app.state()).profiles.some((p) => p.id === a));
  await until('its cookies to go', () => cookies(a), (n) => n === 0);

  await app.call('clearProfileData', [d]);
  await until('cleared cookies', () => cookies(d), (n) => n === 0);
  assert.equal(await cookies(b), 1, 'other profiles keep theirs');
  assert.ok((await app.state()).profiles.some((p) => p.id === d), 'clearing does not delete the profile');
  await app.call('openBrowser', d);
  const reopened = await until('the cleared profile', () => app.browsers(), (l) => l.some((x) => x.profileId === d && x.tabs[0]?.title.startsWith('Visitor')));
  const fresh = await app.js(reopened.find((x) => x.profileId === d).tabs[0].wc, 'document.querySelector("#visitor").textContent');
  assert.notEqual(fresh, jars[d], 'a cleared profile is a new visitor');
});

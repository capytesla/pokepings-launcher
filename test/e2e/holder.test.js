'use strict';
const assert = require('node:assert/strict');
const { scenario, until } = require('./helpers/app');

const held = (s) => Object.entries(s.browsers).filter(([, b]) => b.status === 'held').map(([id]) => id);

scenario('queue batches: Done holds the batch without reloading it, opens the next, and a held page comes back as it is', async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0, layout: 'grid' });
  await app.call('startBatch', { url: site.url('/live/q?after=600'), total: 5, size: 2, displayId: null, auto: false });

  let state = await app.untilState('first batch of 2 waiting for Done', (s) => s.batch?.active && !s.batch.opening && s.batch.current.length === 2
    && s.batch.current.every((id) => s.browsers[id]?.status === 'open'));
  assert.equal(state.batch.toGo, 3);
  const first = state.batch.current;
  // Every browser of the batch shows the Done button.
  const wins = await until('two windows', () => app.browsers(), (l) => l.length === 2);
  for (const w of wins) assert.deepEqual((await app.uiState(w)).batch, { held: 0, total: 5, size: 2, auto: false });
  const pageIds = (await app.browsers()).flatMap((w) => w.views.filter((v) => v.url.includes('/live/q')).map((v) => v.wc));
  const requestsBefore = site.requests.filter((r) => r.path.startsWith('/live/q')).length;

  // Done from a browser's own button.
  // The window goes away while it answers, so the reply may never come.
  await app.command(wins[0], 'batchDone', {}).catch(() => {});
  state = await app.untilState('second batch open, first held', (s) => s.batch.held === 2 && s.batch.current.length === 2 && !s.batch.opening
    && first.every((id) => s.browsers[id]?.status === 'held'));
  assert.equal(site.requests.filter((r) => r.path.startsWith('/live/q')).length, requestsBefore + 2, 'held pages were not reloaded, only the next two loaded');
  // The held pages keep running with no window: their title keeps ticking.
  const ticks = () => app.main(({ webContents }, ids) => ids.map((i) => webContents.fromId(i)?.getTitle()), pageIds);
  const t1 = await ticks();
  await new Promise((r) => setTimeout(r, 1500));
  const t2 = await ticks();
  for (const [i, t] of t2.entries()) assert.ok(Number(t.split(' ')[1]) > Number(t1[i].split(' ')[1]) + 3, `held page ${i} kept running: ${t1[i]} -> ${t}`);
  assert.ok(state.browsers[first[0]].heldAt > 0);
  assert.equal(state.browsers[first[0]].queue?.kind, 'wait');

  // Normal Launch must not open a second page for a held profile.
  await app.call('batchDone');
  state = await app.untilState('last batch of one', (s) => s.batch.held === 4 && !s.batch.opening && s.batch.current.length === 1);
  await app.call('batchDone');
  state = await app.untilState('finished with five held', (s) => !s.batch.active && held(s).length === 5);
  assert.equal((await app.browsers()).length, 0, 'no windows left');

  // Back into a real browser: the same page, not reloaded.
  const live = site.requests.length;
  await app.call('showHeld', first[0]);
  state = await app.untilState('shown again', (s) => s.browsers[first[0]]?.status === 'open');
  const [win] = await until('one window', () => app.browsers(), (l) => l.length === 1 && l[0].visible);
  assert.ok(win.views.some((v) => pageIds.includes(v.wc)), 'the same web contents');
  assert.equal(site.requests.length, live, 'nothing was loaded again');
  assert.equal((await app.uiState(win)).batch, null);

  await app.call('dropHeld', first[1]);
  await app.untilState('dropped', (s) => !s.browsers[first[1]]);
  await app.call('dropAllHeld');
  await app.untilState('none held', (s) => held(s).length === 0);
});

scenario('a held queue that lets the browser in says so', async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('startBatch', { url: site.url('/live/q?after=4'), total: 1, size: 1, displayId: null, auto: false });
  await app.untilState('batch open', (s) => s.batch?.active && !s.batch.opening && s.batch.current.length === 1);
  await app.call('batchDone');
  await app.untilState('let in', (s) => Object.values(s.browsers).some((b) => b.status === 'held' && b.turn), 20_000);
});

scenario('Done holds only the browsers past the robot check; the rest stay open into the next batch', async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('startBatch', { url: site.url('/check/q'), total: 3, size: 2, displayId: null, auto: false });
  let state = await app.untilState('both on the robot check', (s) => s.batch?.active && !s.batch.opening && s.batch.current.length === 2
    && s.batch.current.every((id) => s.browsers[id]?.queue?.kind === 'check'));
  const [solved, unsolved] = state.batch.current;
  assert.equal(state.batch.unsolved, 2);
  // The person solves one of them.
  const wins = await app.browsers();
  const win = wins.find((w) => w.profileId === solved);
  await app.js(win.tabs[0].wc, `document.getElementById('solve').click()`);
  await app.untilState('one in line', (s) => s.browsers[solved]?.queue?.kind === 'wait');
  await app.call('batchDone');
  state = await app.untilState('solved held, unsolved carried with one new', (s) => !s.batch.opening && s.batch.current.length === 2
    && s.browsers[solved]?.status === 'held' && s.browsers[unsolved]?.status === 'open');
  assert.ok(state.batch.current.includes(unsolved));
  assert.equal(state.batch.held, 1);
  assert.equal(state.batch.toGo, 0);
});

scenario("the waiting room's progress bar shows on the tile, with the hot dog", async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('startBatch', { url: site.url('/queue/wait?text=20%20minutes&progress=37'), total: 1, size: 1, displayId: null, auto: false });
  let state = await app.untilState('progress read', (s) => Object.values(s.browsers).some((b) => b.queue?.progress === 37));
  const [id] = state.batch.current;
  const tile = async () => (await app.launcher()).evaluate(() => {
    const bar = document.querySelector('.tile .glizzy');
    return bar && { hidden: bar.hidden, p: bar.style.getPropertyValue('--p'), dog: bar.querySelector('.glizzy-dog').textContent };
  });
  await until('bar on the open tile', tile, (t) => t && !t.hidden && t.p === '37%' && t.dog === '\u{1F32D}');
  await app.call('batchDone');
  state = await app.untilState('held keeps its progress', (s) => s.browsers[id]?.status === 'held' && s.browsers[id].queue?.progress === 37);
  await until('bar on the held tile', tile, (t) => t && !t.hidden && t.p === '37%');
});

scenario('the launcher panel runs the batches: Start, the batch message, Done', async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0, count: 2 });
  const page = await app.launcher();
  await page.fill('#link', site.url('/queue/wait?text=5%20minutes'));
  await page.check('input[name="hold-size"][value="1"]');
  await page.uncheck('#hold-auto');
  await page.click('#hold-go');
  await page.waitForSelector('#hold-run:not([hidden])');
  const minimized = () => app.main(({ BrowserWindow }) => BrowserWindow.getAllWindows().find((w) => /launcher/.test(w.webContents.getURL()))?.isMinimized());
  await until('launcher out of the way', minimized, (m) => m === true);
  // It stays down while the browser opens and the person works in it.
  await until('a browser on screen', () => app.browsers(), (l) => l.length === 1 && l[0].visible);
  await until('the captcha window has the focus', () => app.main(({ BaseWindow }) => {
    const focused = BaseWindow.getFocusedWindow();
    return Boolean(focused) && !/launcher/.test(focused.getTitle?.() ?? '') && focused.getTitle() !== 'PokePings Launcher';
  }));
  for (let i = 0; i < 10; i++) {
    assert.equal(await minimized(), true, 'the launcher came back over the captcha');
    await new Promise((r) => setTimeout(r, 300));
  }
  await until('the batch message', () => page.textContent('#hold-say'), (t) => /Solve all captchas in the 1 window/.test(t));
  assert.equal(await page.textContent('#hold-step'), '0 of 2 held');
  await until('Done can be pressed', () => page.isEnabled('#hold-done'));
  await page.click('#hold-done');
  await until('batch 2', () => page.textContent('#hold-step'), (t) => t === '1 of 2 held');
  await until('Done can be pressed again', () => page.isEnabled('#hold-done'));
  await page.click('#hold-done');
  await page.waitForSelector('#hold-run[hidden]', { state: 'attached' });
  await until('two held', () => page.textContent('#hold-count'), (t) => t.startsWith('2 queues held'));
  await until('launcher back when the run is over', minimized, (m) => m === false);
  assert.equal(await page.isVisible('#hold-go'), true);
});

scenario('auto-hold: a window is held by itself once it is in line, and a new one opens in its place', async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('startBatch', { url: site.url('/check/q'), total: 3, size: 2, displayId: null });
  let state = await app.untilState('two on the robot check', (s) => s.batch?.active && !s.batch.opening && s.batch.current.length === 2
    && s.batch.current.every((id) => s.browsers[id]?.queue?.kind === 'check'));
  const [first, second] = state.batch.current;
  const solve = async (id) => {
    const win = (await app.browsers()).find((w) => w.profileId === id);
    await app.js(win.tabs[0].wc, `document.getElementById('solve').click()`);
  };
  await solve(first);
  state = await app.untilState('first held by itself, third opened', (s) => s.browsers[first]?.status === 'held'
    && s.batch.current.length === 2 && s.batch.current.includes(second) && s.batch.toGo === 0);
  const third = state.batch.current.find((id) => id !== second);
  await app.untilState('third on its check', (s) => s.browsers[third]?.queue?.kind === 'check');
  await solve(second);
  await solve(third);
  state = await app.untilState('all three held, run over', (s) => !s.batch.active && [first, second, third].every((id) => s.browsers[id]?.status === 'held'));
  assert.equal((await app.browsers()).length, 0);
});

scenario('held queues sort closest first on the board', async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('createProfiles', 3);
  const ids = (await app.state()).profiles.map((p) => p.id);
  const urls = ['/queue/wait?text=more%20than%20an%20hour&progress=5', '/queue/wait?text=10%20minutes&progress=80', '/queue/wait?text=40%20minutes&progress=30'];
  for (const [i, id] of ids.entries()) {
    await app.call('updateProfile', id, { link: site.url(urls[i]) });
  }
  await app.call('startBatch', { url: site.url('/page/x'), total: 3, size: 3, displayId: null, auto: false });
  await app.untilState('all three read', (s) => ids.every((id) => s.browsers[id]?.queue?.progress >= 0));
  await app.call('batchDone');
  await app.untilState('held', (s) => ids.every((id) => s.browsers[id]?.status === 'held'));
  const page = await app.launcher();
  const order = await until('sorted tiles', () => page.evaluate(() => [...document.querySelectorAll('#board .tile')].map((t) => t.querySelector('.tile-tail').textContent.trim())),
    (o) => o.slice(0, 3).join() === '2,3,1');
  assert.deepEqual(order.slice(0, 3), ['2', '3', '1']);
});

scenario("Costco's real waiting-room page: wait, hot dog progress, auto-hold, slowing far back, and the turn", async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  // Starts far back at 8%, climbs 30% a second, and lets the browser in after 8 seconds.
  await app.call('startBatch', { url: site.url('/costco/q?progress=8&step=12&after=12'), total: 1, size: 1, displayId: null });
  let state = await app.untilState('auto-held from the real markup', (s) => Object.values(s.browsers).some((b) => b.status === 'held'));
  const [id] = Object.keys(state.browsers);
  assert.equal(state.browsers[id].queue.kind, 'wait');
  const throttled = () => app.main(({ webContents }) => webContents.getAllWebContents().filter((w) => w.getURL().includes('/costco/')).map((w) => w.getBackgroundThrottling()));
  await until('slowed while far back', throttled, (t) => t.length === 1 && t[0] === true);
  const seen = await app.untilState('progress climbing past the slow mark', (s) => s.browsers[id]?.queue?.progress >= 70, 15_000);
  assert.ok(Number.isFinite(seen.browsers[id].queue.progress));
  await until('full speed once close', throttled, (t) => t[0] === false);
  await app.untilState('almost through first', (s) => s.browsers[id]?.near === true, 15_000);
  await app.untilState('let in', (s) => s.browsers[id]?.turn === true, 20_000);
});


scenario("a tab's Hold button holds that browser's page, in a batch or not", async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('launch', { url: site.url('/live/q?after=600'), count: 2, layout: 'tabs', displayId: null });
  const [win] = await until('one tabs window', () => app.browsers(), (l) => l.length === 1 && l[0].tabs.length === 2);
  const ui = await app.uiState(win);
  const tab = ui.tabs[0];
  assert.equal(await app.js(win.ui, `!document.querySelector('.tab .hold').hidden`), true, 'web pages show the Hold button');
  await app.command(win, 'holdTab', { id: tab.id });
  const state = await app.untilState('that one held', (s) => s.browsers[tab.profile.id]?.status === 'held');
  const other = Object.keys(state.browsers).find((id) => id !== tab.profile.id);
  assert.equal(state.browsers[other].status, 'open', 'the other tab stays');
});

scenario('Clear all cookies empties every browser but the held ones', async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('createProfiles', 3);
  const ids = (await app.state()).profiles.map((p) => p.id);
  const jar = (id) => app.main(async ({ session }, id) => (await session.fromPartition(`persist:pp-${id}`).cookies.get({})).length, id);
  for (const id of ids) {
    await app.main(({ session }, id) => session.fromPartition(`persist:pp-${id}`).cookies.set({ url: 'https://www.costco.com', name: 'QueueITAccepted', value: 'x', expirationDate: Date.now() / 1000 + 3600 }), id);
  }
  await app.call('openBrowser', ids[0]);
  await app.untilState('open', (s) => s.browsers[ids[0]]?.status === 'open');
  await app.call('holdBrowser', ids[0]);
  await app.untilState('held', (s) => s.browsers[ids[0]]?.status === 'held');
  const page = await app.launcher();
  await page.click('#hold-cookies');
  await page.click('#confirm-yes'); // it asks first
  await until('cleared', () => page.textContent('#hold-cookies'), (t) => t === 'Cookies cleared');
  assert.equal(await jar(ids[0]), 1, 'the held queue keeps its cookies');
  for (const id of ids.slice(1)) assert.equal(await jar(id), 0);
});

scenario('closing a queue window by hand holds it again instead of losing it', async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('launch', { url: site.url('/live/q?after=600'), count: 1, layout: 'stack', displayId: null });
  const [win] = await until('one window', () => app.browsers(), (l) => l.length === 1);
  const id = Object.keys((await app.state()).browsers)[0];
  await app.untilState('in line', (s) => s.browsers[id]?.queue?.kind === 'wait');
  const [tab] = (await app.uiState(win)).tabs;
  await app.command(win, 'closeTab', { id: tab.id }).catch(() => {}); // the tab's X
  await app.untilState('held, not closed', (s) => s.browsers[id]?.status === 'held');
  // Shown again from holding, then closed with the window's X: held again.
  await app.call('showHeld', id);
  await app.untilState('open again', (s) => s.browsers[id]?.status === 'open');
  await app.main(({ BaseWindow }) => BaseWindow.getAllWindows().find((w) => /Browser/.test(w.getTitle()))?.close());
  await app.untilState('held again', (s) => s.browsers[id]?.status === 'held');
  // The launcher's own close still ends it for good.
  await app.call('dropHeld', id);
  await app.untilState('gone', (s) => s.browsers[id]?.status !== 'held');
});

scenario('quitting with a held queue asks first, and keeping the app running keeps the queue', async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('launch', { url: site.url('/live/q?after=600'), count: 1, layout: 'stack', displayId: null });
  await until('one window', () => app.browsers(), (l) => l.length === 1);
  const id = Object.keys((await app.state()).browsers)[0];
  await app.call('holdBrowser', id);
  await app.untilState('held', (s) => s.browsers[id]?.status === 'held');
  // The question is a native dialog: answered here with "Keep the app running".
  await app.main(({ app: electronApp, dialog }) => {
    globalThis.asked = [];
    dialog.showMessageBoxSync = (_w, options) => { globalThis.asked.push((options ?? _w).message); return 1; };
    electronApp.quit();
  });
  await new Promise((r) => setTimeout(r, 800));
  const asked = await app.main(() => globalThis.asked);
  assert.match(asked[0], /lose 1 held queue/);
  assert.equal((await app.state()).browsers[id]?.status, 'held', 'still held, the app kept running');
  await app.main(({ dialog }) => { dialog.showMessageBoxSync = () => 0; }); // so the test can end the app
});

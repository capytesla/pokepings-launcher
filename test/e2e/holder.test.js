'use strict';
const assert = require('node:assert/strict');
const { scenario, until } = require('./helpers/app');

const held = (s) => Object.entries(s.browsers).filter(([, b]) => b.status === 'held').map(([id]) => id);

scenario('queue batches: Done holds the batch without reloading it, opens the next, and a held page comes back as it is', async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0, layout: 'grid' });
  await app.call('startBatch', { url: site.url('/live/q?after=600'), total: 5, size: 2, displayId: null });

  let state = await app.untilState('first batch of 2 waiting for Done', (s) => s.batch?.active && !s.batch.opening && s.batch.current.length === 2
    && s.batch.current.every((id) => s.browsers[id]?.status === 'open'));
  assert.equal(state.batch.batches, 3);
  const first = state.batch.current;
  // Every browser of the batch shows the Done button.
  const wins = await until('two windows', () => app.browsers(), (l) => l.length === 2);
  for (const w of wins) assert.deepEqual((await app.uiState(w)).batch, { batch: 1, batches: 3, size: 2 });
  const pageIds = (await app.browsers()).flatMap((w) => w.views.filter((v) => v.url.includes('/live/q')).map((v) => v.wc));
  const requestsBefore = site.requests.filter((r) => r.path.startsWith('/live/q')).length;

  // Done from a browser's own button.
  // The window goes away while it answers, so the reply may never come.
  await app.command(wins[0], 'batchDone', {}).catch(() => {});
  state = await app.untilState('second batch open, first held', (s) => s.batch.batch === 2 && !s.batch.opening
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
  state = await app.untilState('last batch of one', (s) => s.batch.batch === 3 && !s.batch.opening && s.batch.current.length === 1);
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
  await app.call('startBatch', { url: site.url('/live/q?after=4'), total: 1, size: 1, displayId: null });
  await app.untilState('batch open', (s) => s.batch?.active && !s.batch.opening && s.batch.current.length === 1);
  await app.call('batchDone');
  await app.untilState('let in', (s) => Object.values(s.browsers).some((b) => b.status === 'held' && b.turn), 20_000);
});

scenario('Done holds only the browsers past the robot check; the rest stay open into the next batch', async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('startBatch', { url: site.url('/check/q'), total: 3, size: 2, displayId: null });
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
  assert.equal(state.batch.batch, 2);
  assert.equal(state.batch.carried, 1);
});

scenario("the waiting room's progress bar shows on the tile, with the hot dog", async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('startBatch', { url: site.url('/queue/wait?text=20%20minutes&progress=37'), total: 1, size: 1, displayId: null });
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
  await page.fill('#hold-size', '1');
  await page.click('#hold-go');
  await page.waitForSelector('#hold-run:not([hidden])');
  await until('the batch message', () => page.textContent('#hold-say'), (t) => /Solve all captchas in the 1 window/.test(t));
  assert.equal(await page.textContent('#hold-step'), 'Batch 1 of 2');
  await until('Done can be pressed', () => page.isEnabled('#hold-done'));
  await page.click('#hold-done');
  await until('batch 2', () => page.textContent('#hold-step'), (t) => t === 'Batch 2 of 2');
  await until('Done can be pressed again', () => page.isEnabled('#hold-done'));
  await page.click('#hold-done');
  await page.waitForSelector('#hold-run[hidden]', { state: 'attached' });
  await until('two held', () => page.textContent('#hold-count'), (t) => t.startsWith('2 queues held'));
  assert.equal(await page.isVisible('#hold-go'), true);
});

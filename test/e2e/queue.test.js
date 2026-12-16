'use strict';
const assert = require('node:assert/strict');
const { scenario, until } = require('./helpers/app');

const loaded = (b) => b.tabs.length && b.tabs.every((t) => t.url && !t.loading);
const oneWindow = (app, tabs) => until(`one window with ${tabs} loaded tabs`, () => app.browsers(),
  (l) => l.length === 1 && l[0].visible && l[0].tabs.length === tabs && loaded(l[0]));

scenario('waiting-room times show on the tiles, and the number box jumps between browsers', async ({ start, site }) => {
  const app = await start();
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('launch', { url: site.url('/queue/wait?text=20%20minutes'), count: 3, layout: 'tabs', displayId: null });
  const [win] = await oneWindow(app, 3);

  let state = await app.untilState('three browsers in the queue', (s) => Object.values(s.browsers).length === 3
    && Object.values(s.browsers).every((b) => b.queue?.kind === 'wait' && b.queue.text === '20 minutes'));
  const ids = state.profiles.map((p) => p.id).filter((id) => id in state.browsers);

  // A queue that has not opened yet: its countdown, as a time to count down to.
  let ui = await app.uiState(win);
  const second = ui.tabs.find((t) => t.profile.id === ids[1]);
  await app.command(win, 'selectTab', { id: second.id });
  await app.command(win, 'navigate', { input: site.url('/queue/early?seconds=90') });
  state = await app.untilState('a countdown', (s) => s.browsers[ids[1]]?.queue?.kind === 'early');
  const left = (state.browsers[ids[1]].queue.endsAt - Date.now()) / 1000;
  assert.ok(left > 75 && left <= 91, `about 90 s left, not ${left}`);
  assert.equal(state.browsers[ids[1]].queue.starts, '3:24 PM PST');

  // Any other page clears it.
  await app.command(win, 'navigate', { input: site.url('/page/plain') });
  await app.untilState('no queue', (s) => s.browsers[ids[1]] && !s.browsers[ids[1]].queue);
  assert.equal((await app.state()).browsers[ids[0]].queue.text, '20 minutes', 'the others keep theirs');

  // The number box: type a number and press Enter; a number with no browser is refused; the arrows wrap round.
  ui = await app.uiState(win);
  assert.deepEqual(ui.browsers.map((b) => b.number), [1, 2, 3]);
  const type = (value) => app.js(win.ui, `(() => {
    const input = document.getElementById('jump-number');
    input.focus(); input.value = ${JSON.stringify(value)};
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    return !document.getElementById('jump').hidden;
  })()`);
  const number = async () => (await app.uiState(win)).profile.number;
  assert.equal(await type('1'), true, 'the box is shown in the Tabs layout');
  await until('browser 1', number, (n) => n === 1);
  await type('3');
  await until('browser 3', number, (n) => n === 3);
  await type('9');
  assert.equal(await app.js(win.ui, `document.querySelector('.jump-box').hasAttribute('data-wrong')`), true, 'no browser 9');
  assert.equal(await number(), 3);
  await app.js(win.ui, `document.getElementById('jump-next').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  await until('wrapped round to browser 1', number, (n) => n === 1);
  await app.js(win.ui, `document.getElementById('jump-prev').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
  await until('back to browser 3', number, (n) => n === 3);
});

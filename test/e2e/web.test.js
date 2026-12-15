'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { scenario, sleep, until, realUrl } = require('./helpers/app');
const { startSite, refusedPort } = require('./helpers/server');

async function openOne(app, url) {
  await app.call('saveSettings', { delayMs: 0 });
  await app.call('launch', { url, count: 1, layout: 'grid', displayId: null });
  return (await app.untilBrowsers(1))[0];
}
const PRIVATE = `({ pokepings: typeof window.pokepings, browserUI: typeof window.browserUI, require: typeof window.require,
  process: typeof window.process, module: typeof window.module, electron: typeof window.electron })`;
const NOTHING = { pokepings: 'undefined', browserUI: 'undefined', require: 'undefined', process: 'undefined', module: 'undefined', electron: 'undefined' };

scenario('a refused site shows the error page and Try again works once it is up', async ({ start }) => {
  const app = await start();
  const port = await refusedPort();
  const url = `http://127.0.0.1:${port}/visit/late`;
  await openOne(app, url);
  const onError = () => until('the error page', async () => (await app.browsers())[0].tabs[0], (t) => t.url.startsWith('pokepings://error') && !t.loading);
  let tab = await onError();
  assert.equal(realUrl(tab.url), url);
  const text = await app.js(tab.wc, 'document.body.innerText');
  assert.ok(text.includes('127.0.0.1'), `the page names the site: ${text}`);
  const retry = () => app.js(tab.wc, `(() => {
    const b = [...document.querySelectorAll('button, a')].find((e) => /try again/i.test(e.textContent));
    if (!b) throw new Error('no Try again button');
    b.click();
  })()`);
  await retry(); // still down: must end on the error page again, not on a blank one
  await sleep(800);
  tab = await onError();
  assert.equal(realUrl(tab.url), url);
  const site = await startSite({ port });
  try {
    await retry();
    await until('the real page', async () => (await app.browsers())[0].tabs[0], (t) => t.url === url && t.title.startsWith('Visitor'));
  } finally { await site.stop(); }
});

scenario('a dropped connection shows the error page, a slow page does not block the app', async ({ start, site }) => {
  const app = await start();
  const browser = await openOne(app, site.url('/reset'));
  await until('the error page', async () => (await app.browsers())[0].tabs[0], (t) => t.url.startsWith('pokepings://error'));
  await app.command(browser, 'navigate', { input: site.url('/slow?ms=4000') });
  const id = browser.profileId ?? (await app.state()).profiles[0].id;
  await app.untilState('loading to show', (s) => s.browsers[id]?.loading === true, 3000);
  await app.command(browser, 'newTab', { url: site.url('/page/meanwhile') });
  await until('the other tab', async () => (await app.browsers())[0].tabs, (l) => l.some((t) => t.title === 'Page meanwhile'), 3000);
  await until('the slow page', async () => (await app.browsers())[0].tabs, (l) => l.some((t) => t.title === 'Slow page'));
});

scenario('web pages see nothing of the app', async ({ start, site }) => {
  const app = await start();
  const browser = await openOne(app, site.url('/popup'));
  const wc = browser.tabs[0].wc;
  assert.deepEqual(await app.js(wc, PRIVATE), NOTHING);

  const leaks = await app.js(wc, `(async () => {
    const target = 'pokepings://newtab/data.json';
    const tries = {
      fetch: () => fetch(target).then((r) => r.text()),
      xhr: () => new Promise((ok, no) => { const x = new XMLHttpRequest(); x.open('GET', target); x.onload = () => ok(x.responseText); x.onerror = () => no(new Error('blocked')); x.send(); }),
      frame: () => new Promise((ok, no) => { const f = document.createElement('iframe'); f.src = target; f.onload = () => { try { ok(f.contentDocument.body.innerText); } catch (e) { no(e); } }; document.body.append(f); setTimeout(() => no(new Error('no load')), 1500); }),
    };
    const out = {};
    for (const [name, run] of Object.entries(tries)) { try { const text = await run(); out[name] = text ? 'READ ' + text : 'blocked'; } catch { out[name] = 'blocked'; } }
    return out;
  })()`);
  assert.deepEqual(leaks, { fetch: 'blocked', xhr: 'blocked', frame: 'blocked' });

  const prefs = await app.main(({ webContents }, id) => {
    const p = webContents.fromId(id).getLastWebPreferences();
    return { sandbox: p.sandbox, contextIsolation: p.contextIsolation, nodeIntegration: Boolean(p.nodeIntegration), webSecurity: p.webSecurity !== false, preload: Boolean(p.preload) };
  }, wc);
  assert.deepEqual(prefs, { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, preload: false });
  const agent = await app.js(wc, 'navigator.userAgent');
  assert.doesNotMatch(agent, /Electron/);

  // Both ways a page opens another one: it stays in the same profile and is just as locked in.
  await app.js(wc, 'document.querySelector("#blank").click()');
  await app.js(wc, 'document.querySelector("#open").click()');
  const opened = await until('both popups', () => app.main(({ webContents }) => webContents.getAllWebContents()
    .filter((w) => /\/visit\/(blank|opened)$/.test(w.getURL()) && !w.isLoading()).map((w) => ({ wc: w.id, storage: w.session.storagePath }))), (l) => l.length === 2);
  for (const page of opened) {
    assert.equal(page.storage, browser.tabs[0].storage, 'same profile');
    assert.deepEqual(await app.js(page.wc, PRIVATE), NOTHING);
  }
});

scenario('a web page cannot close over the launcher or our toolbar', async ({ start, site }) => {
  const app = await start();
  const browser = await openOne(app, site.url('/page/host'));
  const page = await app.launcher();
  const home = page.url();
  for (const code of [`location.href = ${JSON.stringify(site.url('/page/evil'))}`, `window.open(${JSON.stringify(site.url('/page/evil'))})`,
    `(() => { const a = document.createElement('a'); a.href = ${JSON.stringify(site.url('/page/evil'))}; document.body.append(a); a.click(); a.remove(); })()`]) {
    await page.evaluate(code).catch(() => {});
    await app.js(browser.ui, code).catch(() => {});
    await sleep(400);
  }
  assert.equal(page.url(), home);
  const ui = await app.main(({ webContents }, id) => webContents.fromId(id).getURL(), browser.ui);
  assert.match(ui, /\/renderer\/browser\/index\.html/);
  assert.equal(await page.evaluate(() => typeof window.pokepings.getState), 'function');
  const evil = site.requests.filter((r) => r.path.includes('evil'));
  assert.deepEqual(evil, [], 'the app windows never requested the page');
  assert.equal((await app.main(({ BaseWindow }) => BaseWindow.getAllWindows().length)), 2);
  // Nor may they be used to reach Node.
  assert.deepEqual(await page.evaluate(() => [typeof window.require, typeof window.process]), ['undefined', 'undefined']);
});

scenario('downloads land in the Downloads folder and leave the page alone', async ({ start, site, temp }) => {
  const app = await start();
  const browser = await openOne(app, site.url('/page/files'));
  await app.js(browser.tabs[0].wc, `location.href = ${JSON.stringify(site.url('/download'))}`);
  const file = path.join(temp, 'downloads', 'hello.bin');
  await until('the file', () => fs.existsSync(file) && fs.readFileSync(file, 'utf8'), (s) => s === 'hello from the download');
  assert.equal((await app.browsers())[0].tabs.find((t) => t.visible).url, site.url('/page/files'));
});

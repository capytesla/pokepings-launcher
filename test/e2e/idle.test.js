'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { scenario, spawnPlain, sleep, until, killTree } = require('./helpers/app');
const { startLoggingProxy } = require('./helpers/server');

/** Runs one expression in a page through the DevTools port, without Playwright's switches. */
async function evaluate(port, match, expression) {
  const target = await until(`page ${match}`, async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((p) => match.test(p.url)));
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error('DevTools socket failed')); });
    const reply = new Promise((resolve) => { socket.onmessage = (m) => resolve(JSON.parse(m.data)); });
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    const { result } = await reply;
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  } finally { socket.close(); }
}

scenario('left alone, the app asks the network for nothing', async ({ dataDir, site, records }) => {
  const proxy = await startLoggingProxy();
  const child = spawnPlain({ dataDir, args: [`--proxy-server=${proxy.address}`, '--remote-debugging-port=0'] });
  try {
    const port = await until('the DevTools port', () => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(child.output)?.[1]);
    const launcher = /\/launcher\/index\.html/;
    await until('the launcher', () => evaluate(port, launcher, 'typeof window.pokepings'), (v) => v === 'object');
    await sleep(15_000);
    assert.deepEqual(proxy.attempts, [], 'launcher only');

    // A browser on a local page with a new-tab page behind it: spelling, icons and updates would show up here.
    await evaluate(port, launcher, `window.pokepings.launch({ url: ${JSON.stringify(site.url('/page/idle'))}, count: 1, layout: 'grid', displayId: null }).then(() => null)`);
    const ui = /\/browser\/index\.html/;
    await evaluate(port, ui, `Promise.resolve(window.browserUI.command('newTab', {})).then(() => null)`);
    await sleep(8000);
    assert.deepEqual(proxy.attempts, [], 'with a browser and a new tab open');
    assert.deepEqual(records('socket'), [], 'connections made by Node code');
    assert.deepEqual(records('external'), []);

    // Proof that the proxy would have seen it.
    await evaluate(port, ui, `Promise.resolve(window.browserUI.command('navigate', { input: 'http://control.test/' })).then(() => null)`);
    await until('the control request', () => proxy.attempts, (l) => l.some((a) => a.includes('control.test')));
  } finally {
    killTree(child.pid);
    await proxy.stop();
  }
  assert.ok(fs.existsSync(path.join(dataDir, 'launcher.json')) || fs.readdirSync(dataDir).length, 'the test data folder was used');
});

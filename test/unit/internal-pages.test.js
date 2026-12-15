'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { handle } = require('../../src/main/internal-pages');

const LINKS = [{ id: 'a', label: '<img src=x onerror=alert(1)>', url: 'https://poke-pings.com', secret: 'no' }];

function fakeSession() {
  const handlers = new Map();
  let registrations = 0;
  return {
    protocol: {
      isProtocolHandled: (s) => handlers.has(s),
      handle: (s, fn) => { registrations++; handlers.set(s, fn); },
    },
    get registrations() { return registrations; },
    get: (url, init = {}) => handlers.get('pokepings')({ method: 'GET', referrer: '', url, ...init }),
  };
}
function served(options = {}) {
  const s = fakeSession();
  handle(s, { getLinks: () => LINKS, ...options });
  return s;
}

test('registers once per session', () => {
  const s = served();
  handle(s, { getLinks: () => [] });
  assert.equal(s.registrations, 1);
  assert.equal(served().registrations, 1);
});

test('serves both pages with a strict policy', async () => {
  const s = served();
  for (const url of ['pokepings://newtab/', 'pokepings://error/?code=-106&url=https%3A%2F%2Fexample.com']) {
    const r = await s.get(url);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'text/html; charset=utf-8');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('cross-origin-resource-policy'), 'same-origin');
    const csp = r.headers.get('content-security-policy');
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /frame-ancestors 'none'/);
    assert.doesNotMatch(csp, /unsafe|https?:|\*/);
  }
});

test('every file the pages refer to is served with its type', async () => {
  const s = served();
  const types = { css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', png: 'image/png', woff2: 'font/woff2' };
  const tokens = fs.readFileSync(path.join(__dirname, '../../src/renderer/shared/tokens.css'), 'utf8');
  const fonts = [...tokens.matchAll(/url\('([^']+)'\)/g)].map((m) => `/shared/${m[1]}`);
  for (const host of ['newtab', 'error']) {
    const html = await (await s.get(`pokepings://${host}/`)).text();
    assert.doesNotMatch(html, /https?:\/\/|<script>|<style|style="|\son\w+=/);
    const refs = [...html.matchAll(/(?:src|href)="([^"#]+)"/g)].map((m) => m[1]);
    assert.ok(refs.length >= 3);
    for (const ref of [...refs, ...fonts]) {
      const r = await s.get(new URL(ref, `pokepings://${host}/`).href);
      assert.equal(r.status, 200, `${host} ${ref}`);
      assert.equal(r.headers.get('content-type'), types[ref.split('.').pop()]);
    }
  }
});

test('nothing outside the list is served', async () => {
  const s = served();
  for (const url of [
    'pokepings://newtab/../../main/index.js', 'pokepings://newtab/%2e%2e/%2e%2e/package.json',
    'pokepings://newtab/..%2f..%2fmain%2findex.js', 'pokepings://newtab/shared/..%5c..%5cmain%5cindex.js',
    'pokepings://newtab/shared/', 'pokepings://newtab/error.js', 'pokepings://newtab/__proto__', 'pokepings://newtab/constructor',
    'pokepings://error/data.json', 'pokepings://error/resolve?q=a', 'pokepings://launcher/', 'pokepings://constructor/', 'pokepings://__proto__/',
  ]) assert.equal((await s.get(url)).status, 404, url);
  assert.equal((await s.get('pokepings://newtab/', { method: 'POST' })).status, 405);
});

test('data.json holds the current links and only the fields the page needs', async () => {
  let links = LINKS;
  const s = served({ getLinks: () => links });
  const r = await s.get('pokepings://newtab/data.json');
  assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.deepEqual(await r.json(), { links: [{ id: 'a', label: LINKS[0].label, url: LINKS[0].url }] });
  links = [];
  assert.deepEqual(await (await s.get('pokepings://newtab/data.json')).json(), { links: [] });
});

test('requests that come from a website are refused', async () => {
  const s = served();
  for (const referrer of ['https://evil.example/', 'http://localhost:1/', 'pokepings://newtab.evil/', 'pokepings://error/']) {
    assert.equal((await s.get('pokepings://newtab/data.json', { referrer })).status, 403, referrer);
    assert.equal((await s.get('pokepings://newtab/resolve?q=a', { referrer })).status, 403, referrer);
  }
  assert.equal((await s.get('pokepings://newtab/data.json', { referrer: 'pokepings://newtab/' })).status, 200);
});

test('a broken store gives an error answer, not a crash', async (t) => {
  t.mock.method(console, 'error', () => {});
  const s = served({ getLinks: () => { throw new Error('disk'); } });
  const r = await s.get('pokepings://newtab/data.json');
  assert.equal(r.status, 500);
  assert.doesNotMatch(await r.text(), /disk/);
});

test('resolve turns typed text into an address', async () => {
  const s = served({ getSearch: () => 'google' });
  assert.deepEqual(await (await s.get('pokepings://newtab/resolve?q=https%3A%2F%2Fexample.com%2Fa')).json(), { url: 'https://example.com/a' });
  const found = await (await s.get('pokepings://newtab/resolve?q=charizard%20ex%20box')).json();
  assert.match(new URL(found.url).hostname, /google\./);
  const empty = await s.get('pokepings://newtab/resolve?q=');
  assert.equal(empty.status, 400);
  assert.equal(typeof (await empty.json()).error, 'string');
});

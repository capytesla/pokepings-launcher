'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveInput, resolveLink, isWebUrl } = require('../../src/main/url');

const addresses = {
  'poke-pings.com': 'https://poke-pings.com/',
  '  poke-pings.com \n': 'https://poke-pings.com/',
  '\u200bpoke-pings.com\ufeff': 'https://poke-pings.com/',
  'POKE-PINGS.com/Path?x=1': 'https://poke-pings.com/Path?x=1',
  'poke-pings.com/path?x=1#top': 'https://poke-pings.com/path?x=1#top',
  'poke-pings.com?x=a b': 'https://poke-pings.com/?x=a%20b',
  'poke-pings.com/a b': 'https://poke-pings.com/a%20b',
  '//poke-pings.com/x': 'https://poke-pings.com/x',
  'http://poke-pings.com': 'http://poke-pings.com/',
  'HTTPS://poke-pings.com/x': 'https://poke-pings.com/x',
  'https://https://poke-pings.com/x': 'https://poke-pings.com/x',
  '<https://poke-pings.com/x>': 'https://poke-pings.com/x',
  'https://user:pw@poke-pings.com/': 'https://user:pw@poke-pings.com/',
  'http://nas/': 'http://nas/',
  'example.com:8443/a': 'https://example.com:8443/a',
  'example.com:80': 'http://example.com/',
  'example.com.': 'https://example.com./',
  'localhost': 'http://localhost/',
  'localhost:3000': 'http://localhost:3000/',
  'localhost:3000/a?b=1': 'http://localhost:3000/a?b=1',
  'nas:8080/x': 'http://nas:8080/x',
  'app.localhost:5173': 'http://app.localhost:5173/',
  'printer.local': 'http://printer.local/',
  '192.168.1.1': 'http://192.168.1.1/',
  '127.0.0.1:8080/x': 'http://127.0.0.1:8080/x',
  '[::1]:3000/x': 'http://[::1]:3000/x',
  '[2001:db8::1]': 'http://[2001:db8::1]/',
  '::1': 'http://[::1]/',
  'fe80::1': 'http://[fe80::1]/',
  'C:\\page.html': 'file:///C:/page.html',
  'c:/My Files/a#1 50%.html': 'file:///c:/My%20Files/a%231%2050%25.html',
  '"C:\\My Files\\page.html"': 'file:///C:/My%20Files/page.html',
  'file:///C:/page.html': 'file:///C:/page.html',
  'münchen.de': 'https://xn--mnchen-3ya.de/',
  'poké-pings.com/é': 'https://xn--pok-pings-d4a.com/%C3%A9',
  '例え.テスト': 'https://xn--r8jz45g.xn--zckzah/',
};

// [text, is it refused as an unsupported kind of link rather than as "not a link"]
const notAddresses = [
  ['what is a.b', false], ['a.b', false], ['pikachu', false], ['poke-pings.com restock', false],
  ['how to use poke-pings.com/path', false], ['node.js', false], ['index.html', false],
  ['3.14', false], ['1.5', false], ['10:30', false], ['192.168.1', false], ['256.1.1.1', false], ['1/2', false],
  ['and/or', false], ['wait...what', false], ['.com', false], ['me@poke-pings.com', false], ['100%.com', false],
  ['example.com:99999', false], ['example.com:abc', true], ['?pikachu', false], ['/path', false],
  ['::1%eth0', false], ['[::1', false], ['\\\\server', false], ['\\\\?\\C:\\x.html', false],
  ['https://', false], ['https://a.com https://b.com', false], ['https://bad host/', false], [`${'a'.repeat(64)}.com`, false],
  ['C:page.html', false], ['error: something broke', false],
  ['javascript:alert(1)', true], ['  JaVaScRiPt:alert(1)', true], ['java\nscript:alert(1)', false],
  ['data:text/html,<b>x</b>', true], ['about:blank', true], ['mailto:me@poke-pings.com', true], ['tel:12345', false],
  ['ftp://example.com/x', true], ['pokepings://newtab/', true], ['view-source:https://a.com', true], ['blob:https://a.com/1', true],
];

test('addresses resolve the same in the address bar and as a launch link', () => {
  for (const [text, url] of Object.entries(addresses)) {
    assert.equal(resolveLink(text), url, text);
    assert.deepEqual(resolveInput(text, 'bing'), { url }, text);
    assert.equal(resolveLink(url), url, `${url} is stable`);
    assert.ok(isWebUrl(url), url);
  }
});

test('everything else is searched in the address bar and refused as a launch link', () => {
  for (const [text, unsupported] of notAddresses) {
    const url = new URL(resolveInput(text, 'google').url);
    assert.equal(url.origin + url.pathname, 'https://www.google.com/search', text);
    assert.equal(url.searchParams.get('q'), text.replace('\n', ' ').trim());
    assert.throws(() => resolveLink(text), unsupported ? /^Error: Only http, https and file/ : /^Error: That does not look like a link/, text);
  }
});

test('search engines, and odd search text', () => {
  assert.equal(resolveInput('a & b', 'duckduckgo').url, 'https://duckduckgo.com/?q=a+%26+b');
  assert.equal(resolveInput('pikachu', 'bing').url, 'https://www.bing.com/search?q=pikachu');
  for (const bad of [undefined, 'nope', '__proto__']) assert.match(resolveInput('pikachu', bad).url, /^https:\/\/duckduckgo\.com\//);
  assert.doesNotThrow(() => resolveInput('half an emoji \ud83d'));
});

test('empty or non-text input is refused', () => {
  for (const bad of ['', '   ', '\n', '\u200b', undefined, null, 5, {}]) {
    assert.throws(() => resolveInput(bad), /Type a link/);
    assert.throws(() => resolveLink(bad), /Type a link first/);
  }
});

test('isWebUrl', () => {
  for (const yes of ['http://a.com', 'https://a.com/x', 'file:///C:/x.html']) assert.equal(isWebUrl(yes), true);
  for (const no of ['a.com', 'localhost:3000', 'javascript:alert(1)', 'data:text/html,x', 'about:blank', 'pokepings://newtab/', 'https://', '', null, undefined, {}]) {
    assert.equal(isWebUrl(no), false, String(no));
  }
});

test('network shares are never opened, because Windows would send them its sign-in', () => {
  for (const text of ['\\\\server\\share\\page.html', 'file://attacker.example/share/x.html', 'file:///C:/x.html'.replace('///C:', '//evil')]) {
    assert.throws(() => resolveLink(text), text);
    assert.doesNotMatch(resolveInput(text, 'duckduckgo').url, /^file:/, text);
    assert.equal(isWebUrl(`file://evil/share/${encodeURIComponent(text)}`), false);
  }
});

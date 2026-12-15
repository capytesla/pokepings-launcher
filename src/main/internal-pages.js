'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');

const SCHEME = 'pokepings';
const RENDERER = path.join(__dirname, '../renderer');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

const SHARED = {
  '/page.css': 'pages/page.css',
  '/shared/tokens.css': 'shared/tokens.css',
  '/shared/fonts/plus-jakarta-sans.woff2': 'shared/fonts/plus-jakarta-sans.woff2',
  '/shared/fonts/jetbrains-mono.woff2': 'shared/fonts/jetbrains-mono.woff2',
  '/shared/fonts/outfit-wordmark.woff2': 'shared/fonts/outfit-wordmark.woff2',
  '/shared/img/logo-96.png': 'shared/img/logo-96.png',
  '/shared/img/logo-256.png': 'shared/img/logo-256.png',
};

// Requests are looked up here by exact host and path. A request path is never turned into a file path.
const FILES = new Map(Object.entries({
  newtab: { ...SHARED, '/': 'pages/newtab.html', '/newtab.js': 'pages/newtab.js' },
  error: { ...SHARED, '/': 'pages/error.html', '/error.js': 'pages/error.js' },
}).map(([host, files]) => [host, new Map(Object.entries(files))]));

const SECURITY_HEADERS = {
  'content-security-policy': [
    "default-src 'none'", "script-src 'self'", "style-src 'self'", "font-src 'self'", "img-src 'self'",
    "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
    "require-trusted-types-for 'script'", "trusted-types 'none'",
  ].join('; '),
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
};

const cache = new Map();

function readFile(relative) {
  if (!cache.has(relative)) {
    const reading = fs.readFile(path.join(RENDERER, relative));
    reading.catch(() => cache.delete(relative));
    cache.set(relative, reading);
  }
  return cache.get(relative);
}

function respond(status, body, type) {
  return new Response(body, { status, headers: { ...SECURITY_HEADERS, 'content-type': type, 'cache-control': 'no-store' } });
}
const json = (status, value) => respond(status, JSON.stringify(value), 'application/json; charset=utf-8');
const notFound = () => respond(404, 'Not found', 'text/plain; charset=utf-8');

// Chromium already stops other origins reading these answers (the scheme is not CORS enabled). This is a second
// lock for the data endpoints. Our own pages send no referrer.
function fromElsewhere(request) {
  return Boolean(request.referrer) && !/^(about:client|pokepings:\/\/newtab(\/|$))/.test(request.referrer);
}

async function answer(request, { getLinks, getSearch }) {
  if (request.method !== 'GET') return respond(405, 'Method not allowed', 'text/plain; charset=utf-8');
  const url = new URL(request.url);
  const files = FILES.get(url.hostname);
  if (!files) return notFound();

  if (url.hostname === 'newtab' && (url.pathname === '/data.json' || url.pathname === '/resolve')) {
    if (fromElsewhere(request)) return respond(403, 'Forbidden', 'text/plain; charset=utf-8');
    if (url.pathname === '/data.json') {
      return json(200, { links: getLinks().map(({ id, label, url: target }) => ({ id, label, url: target })) });
    }
    try {
      const { resolveInput } = require('./url');
      return json(200, { url: resolveInput(url.searchParams.get('q') ?? '', getSearch()).url });
    } catch (e) {
      return json(400, { error: e.message });
    }
  }

  const file = files.get(url.pathname);
  if (!file) return notFound();
  return respond(200, await readFile(file), TYPES[path.extname(file)]);
}

/** Must run before app 'ready'. */
function registerScheme() {
  const { protocol } = require('electron');
  // corsEnabled stays off: with it, a website could ask to read newtab/data.json.
  protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  ]);
}

/** Serves the internal pages in one session. Calling it again for the same session does nothing. */
function handle(session, { getLinks, getSearch = () => 'duckduckgo' }) {
  if (session.protocol.isProtocolHandled(SCHEME)) return;
  session.protocol.handle(SCHEME, async (request) => {
    try {
      return await answer(request, { getLinks, getSearch });
    } catch (e) {
      console.error('Internal page failed:', e);
      return respond(500, 'Something went wrong', 'text/plain; charset=utf-8');
    }
  });
}

module.exports = { registerScheme, handle };

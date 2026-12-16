'use strict';
const net = require('node:net');
const { pathToFileURL } = require('node:url');

const SEARCH_ENGINES = {
  duckduckgo: 'https://duckduckgo.com/?',
  google: 'https://www.google.com/search?',
  bing: 'https://www.bing.com/search?',
};
const WEB_PROTOCOLS = new Set(['http:', 'https:', 'file:']);

// Things people type that look like a domain but are file names. Only endings that are not real
// top-level domains (so not md, sh, py, zip...).
const FILE_ENDINGS = new Set(('js jsx ts tsx json html htm css scss txt xml yml yaml csv log ini cfg php cpp exe msi dll bat ' +
  'png jpg jpeg gif webp svg ico mp3 wav avi mkv pdf doc docx xls xlsx ppt pptx rar dmg apk').split(' '));
// "tel:12345" would otherwise read as host "tel", port 12345.
const NOT_A_HOST = new Set(['http', 'https', 'file', 'tel', 'sms', 'mailto', 'callto', 'data', 'javascript', 'about', 'blob']);
const LOCAL_ENDING = /\.(localhost|local|lan|internal|test|home\.arpa)$/;
const INVISIBLE = /[\u0000-\u001f\u007f\u200b\u2060\ufeff]+/g;

function clean(text) {
  return typeof text === 'string' ? text.replace(INVISIBLE, ' ').trim() : '';
}

function tryUrl(text) {
  try { return new URL(text); } catch { return null; }
}

function fromFilePath(text) {
  const drive = /^[a-z]:[\\/]/i.test(text);
  // Network shares (\\server\share) are refused: opening one sends the Windows sign-in to that server.
  if (!drive) return null;
  try { return pathToFileURL(text, { windows: true }).href; } catch { return null; }
}

// Text without a scheme. Returns null when it does not look like an address.
function fromBareHost(text) {
  if (net.isIPv6(text)) return tryUrl(`http://[${text}]`)?.href ?? null;

  const [authority] = /^[^/\\?#]*/.exec(text);
  const rest = text.slice(authority.length);
  if (!authority || /[\s@%]/.test(authority)) return null;

  if (authority.startsWith('[')) return tryUrl(`http://${text}`)?.href ?? null;

  const [, name, port] = /^([^:]*)(?::(\d{1,5}))?$/.exec(authority) ?? [];
  if (!name) return null;
  const parsed = tryUrl(`http://${authority}${rest}`);
  if (!parsed) return null;
  const host = parsed.hostname.replace(/\.$/, '');
  const labels = host.split('.');
  if (host.length > 253 || !labels.every((l) => /^[a-z0-9_-]{1,63}$/.test(l))) return null;

  // The URL parser turns "3.14" and "10:30" into IP addresses; only a written-out IPv4 counts.
  if (net.isIPv4(host)) return net.isIPv4(name) ? parsed.href : null;

  if (labels.length === 1) {
    if (host === 'localhost') return parsed.href;
    const isHostWithPort = port?.length >= 2 && /[a-z]/.test(host) && !NOT_A_HOST.has(host);
    return isHostWithPort ? parsed.href : null;
  }
  const ending = labels.at(-1);
  if (!/^([a-z]{2,63}|xn--[a-z0-9-]+)$/.test(ending) || FILE_ENDINGS.has(ending)) return null;
  if (LOCAL_ENDING.test(host) || Number(port) === 80) return parsed.href;
  return tryUrl(`https://${authority}${rest}`)?.href ?? null;
}

function toAddress(cleaned) {
  const quoted = /^(?:"([^"]*)"|'([^']*)'|<([^<>]*)>)$/.exec(cleaned);
  // "https://https://..." happens when a link is pasted after a typed scheme.
  const text = (quoted ? quoted[1] ?? quoted[2] ?? quoted[3] : cleaned).trim().replace(/^(?:https?:\/\/)+(?=https?:\/\/)/i, '');

  const file = fromFilePath(text);
  if (file) return file;
  if (/^(https?|file):/i.test(text)) {
    const u = tryUrl(text);
    return u && !(u.protocol === 'file:' && u.hostname) ? u.href : null;
  }
  return fromBareHost(text.replace(/^\/\//, ''));
}

/** Address-bar rules: an address when it looks like one, otherwise a search. */
function resolveInput(text, search) {
  const cleaned = clean(text);
  if (!cleaned) throw new Error('Type a link or something to search for.');
  const engine = Object.hasOwn(SEARCH_ENGINES, search) ? search : 'duckduckgo';
  return { url: toAddress(cleaned) ?? SEARCH_ENGINES[engine] + new URLSearchParams({ q: cleaned }) };
}

/** Link to launch: never becomes a search. */
function resolveLink(text) {
  const cleaned = clean(text);
  if (!cleaned) throw new Error('Type a link first.');
  const url = toAddress(cleaned);
  if (url) return url;
  if (/^[a-z][a-z0-9+.-]+:(?!\d)\S/i.test(cleaned) && !/^(https?|file):/i.test(cleaned)) {
    throw new Error('Only http, https and file links can be opened.');
  }
  throw new Error('That does not look like a link. Try something like poke-pings.com.');
}

function isWebUrl(url) {
  const u = typeof url === 'string' ? tryUrl(url) : null;
  return Boolean(u) && WEB_PROTOCOLS.has(u.protocol) && !(u.protocol === 'file:' && u.hostname);
}

module.exports = { resolveInput, resolveLink, isWebUrl, SEARCH_ENGINES };

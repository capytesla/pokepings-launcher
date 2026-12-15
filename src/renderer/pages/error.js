'use strict';
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

const NAMES = {
  '-6': 'ERR_FILE_NOT_FOUND', '-7': 'ERR_TIMED_OUT', '-20': 'ERR_BLOCKED_BY_CLIENT', '-21': 'ERR_NETWORK_CHANGED',
  '-27': 'ERR_BLOCKED_BY_RESPONSE', '-100': 'ERR_CONNECTION_CLOSED', '-101': 'ERR_CONNECTION_RESET',
  '-102': 'ERR_CONNECTION_REFUSED', '-104': 'ERR_CONNECTION_FAILED', '-105': 'ERR_NAME_NOT_RESOLVED',
  '-106': 'ERR_INTERNET_DISCONNECTED', '-107': 'ERR_SSL_PROTOCOL_ERROR', '-109': 'ERR_ADDRESS_UNREACHABLE',
  '-118': 'ERR_CONNECTION_TIMED_OUT', '-130': 'ERR_PROXY_CONNECTION_FAILED', '-137': 'ERR_NAME_RESOLUTION_FAILED',
  '-200': 'ERR_CERT_COMMON_NAME_INVALID', '-201': 'ERR_CERT_DATE_INVALID', '-202': 'ERR_CERT_AUTHORITY_INVALID',
  '-310': 'ERR_TOO_MANY_REDIRECTS', '-324': 'ERR_EMPTY_RESPONSE',
};

function target() {
  try {
    const url = new URL(params.get('url'));
    return ['http:', 'https:', 'file:'].includes(url.protocol) ? url : null;
  } catch { return null; }
}

const url = target();
const raw = (params.get('code') ?? '').trim().replace(/^net::/, '').slice(0, 60);
const code = NAMES[raw] ?? (/^(ERR_[A-Z0-9_]+|-\d+|crashed)$/.test(raw) ? raw : '');
const host = url && url.protocol !== 'file:' ? url.host : '';
const site = host || 'this page';
const local = Boolean(url) && /^(localhost|.+\.localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(url.hostname);

const isCert = /^ERR_(CERT|SSL|BAD_SSL|ECH)_/.test(code) || /^-2\d\d$/.test(code);
const isNetwork = /^ERR_(INTERNET_|NAME_|DNS_|ADDRESS_|CONNECTION_|NETWORK_|PROXY_|TIMED_OUT|EMPTY_RESPONSE|SOCKET_|QUIC_|HTTP2_)/.test(code);

// A failed lookup while the computer is offline says nothing about the site, so offline wins over the reported code.
function kind() {
  if (code === 'crashed') return 'crashed';
  if (url?.protocol === 'file:') return 'file';
  if (isCert) return 'certificate';
  if (code === 'ERR_INTERNET_DISCONNECTED') return 'offline';
  if (isNetwork && !local && !navigator.onLine) return 'offline';
  if (code === 'ERR_CONNECTION_REFUSED') return local ? 'localRefused' : 'refused';
  if (/^ERR_(NAME_|DNS_|ADDRESS_INVALID|INVALID_URL)/.test(code)) return 'notFound';
  if (/TIMED_OUT$/.test(code)) return 'timeout';
  if (/^ERR_PROXY_|^ERR_TUNNEL_/.test(code)) return 'proxy';
  if (code === 'ERR_TOO_MANY_REDIRECTS') return 'redirects';
  if (/^ERR_BLOCKED_/.test(code)) return 'blocked';
  if (isNetwork) return 'interrupted';
  return 'other';
}

const TEXT = {
  offline: ['You are offline', `This computer has no internet connection, so ${site} could not be reached.`,
    'Check the Wi-Fi or the network cable.'],
  notFound: ['Address not found', `There is no website at ${site}, or it could not be looked up.`,
    'Check the spelling. If other sites fail too, the problem is your connection.'],
  refused: ['Connection refused', `${site} was reached but did not accept the connection.`,
    'It may be down for a moment, or a firewall is in the way. Wait a little, then try again.'],
  localRefused: ['Nothing is running there', `No program on this computer is answering at ${site}.`,
    'Start it, or check the port number, then try again.'],
  timeout: ['No answer in time', `${site} took too long to answer.`,
    'It may be busy, or your connection may be slow. Wait a little, then try again.'],
  certificate: ['This connection is not safe', `${site} could not prove that it is the real site, so it was not opened.`,
    'Check that the date and time on this computer are right. On public Wi-Fi, sign in to the network first.'],
  proxy: ['The proxy did not answer', 'This computer is set to use a proxy or VPN, and it could not be reached.',
    'Check the proxy in Windows settings, or your VPN, then try again.'],
  redirects: ['The site keeps redirecting', `${site} sent this browser round in circles.`,
    'Old cookies are a common cause. Clearing this browser’s data in the launcher signs it out and often fixes it.'],
  blocked: ['Page blocked', `${site} could not be opened because the request was blocked.`,
    'If you followed a link, try typing the address yourself.'],
  interrupted: ['The connection was cut off', `The connection to ${site} broke before the page arrived.`,
    'This is often short. Try again.'],
  file: ['File not opened', 'The file is not there, or Windows did not allow it to be read.',
    'Check that it has not been moved or renamed.'],
  crashed: ['This page stopped working', 'The page ran into a problem and closed. Your other tabs and browsers are not affected.',
    'Try again to load it. If it keeps happening, this computer may be short of memory.'],
  other: ['This page could not be opened', `Something went wrong while opening ${site}.`, 'Try again in a moment.'],
};

let leaving = false;
function retry() {
  if (!url || leaving) return;
  leaving = true;
  $('waiting').textContent = 'Trying again';
  location.replace(url.href);
  // A navigation that never starts leaves us here; let the button work again.
  setTimeout(() => { leaving = false; render(); }, 15_000);
}

function render() {
  const now = kind();
  const [title, what, todo] = TEXT[now];
  document.title = title;
  $('title').textContent = title;
  $('what').textContent = what;
  $('todo').textContent = todo;
  $('waiting').textContent = now === 'offline' ? 'Waiting for the connection. This page tries again by itself.' : '';
  return now;
}

// At most one automatic try per address every 30 s, or a page that fails while Windows says "online" would loop.
function autoRetry() {
  if (!url || leaving) return;
  const key = `retried ${url.href}`;
  try {
    if (Date.now() - Number(sessionStorage.getItem(key)) < 30_000) return;
    sessionStorage.setItem(key, String(Date.now()));
  } catch { return; }
  // Windows reports the connection a moment before lookups work. The random part keeps twenty browsers from asking at once.
  setTimeout(() => { if (navigator.onLine) retry(); }, 1000 + Math.random() * 1500);
}

$('address').textContent = url ? url.href : '';
$('address-row').hidden = !url;
$('code').textContent = code;
$('code-row').hidden = !code;
$('retry').hidden = !url || url.protocol === 'file:';
$('retry').addEventListener('click', retry);

const first = render();
if (isNetwork && !local) addEventListener('online', autoRetry);
addEventListener('offline', () => { if (!leaving) render(); });
if (first === 'offline' && navigator.onLine) autoRetry();

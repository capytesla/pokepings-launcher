'use strict';
/* Pure helpers for the address field. */

// Country endings that are sold one level down (poke.co.uk). A miss only means the emphasis starts one word later.
const SECOND_LEVEL = /^(co|com|org|net|gov|ac|edu|ne|or|go|gob|gouv|ltd|plc|me|sch|nhs|police)$/;

function splitHost(host) {
  const name = host.replace(/:\d+$/, '');
  if (name.startsWith('[') || /^[\d.]+$/.test(name)) return ['', host];
  const labels = host.split('.');
  const keep = labels.length > 2 && /^[a-z]{2}(:\d+)?$/.test(labels.at(-1)) && SECOND_LEVEL.test(labels.at(-2)) ? 3 : 2;
  const domain = labels.slice(-keep).join('.');
  return [host.slice(0, host.length - domain.length), domain];
}

// Percent-encoding is only undone when nothing in the result could hide, reorder or imitate part of the address.
function readable(text) {
  try {
    const plain = decodeURI(text);
    return /[\p{C}\p{Z}\p{Bidi_Control}\p{Default_Ignorable_Code_Point}%]/u.test(plain) ? text : plain;
  } catch { return text; }
}

function parse(text) {
  try { return new URL(text); } catch { return null; }
}

/** What the field holds for a tab: the real address, nothing on the new tab page, the wanted address on an error page. */
function addressOf(tabUrl) {
  const url = parse(tabUrl);
  if (!url) return tabUrl || '';
  if (url.protocol !== 'pokepings:') return tabUrl;
  return url.hostname === 'error' ? url.searchParams.get('url') ?? '' : '';
}

/** The short form shown while the field is not in use: { sub, domain, rest }, or null to show the text as it is. */
function tidyAddress(address) {
  const url = parse(address);
  if (!url) return null;
  if (url.protocol === 'file:') {
    const path = readable(url.pathname).replace(/^\/([A-Za-z]:)/, '$1');
    const cut = path.lastIndexOf('/') + 1;
    return { sub: (url.host && `//${url.host}`) + path.slice(0, cut), domain: path.slice(cut), rest: url.search + url.hash };
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const [sub, domain] = splitHost(url.host);
  const rest = readable(url.pathname + url.search + url.hash);
  return { sub: sub === 'www.' ? '' : sub, domain, rest: rest === '/' ? '' : rest };
}

/** Plain http to another computer. Nothing leaves this one for localhost, so that is not marked. */
function isInsecure(tabUrl) {
  const url = parse(tabUrl);
  return url?.protocol === 'http:' && !/^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])$/.test(url.hostname);
}

function tabTitle(tab) {
  if (tab.title) return tab.title;
  const address = addressOf(tab.url);
  return address ? parse(address)?.host.replace(/^www\./, '') || address : 'New tab';
}

function tabLetter(tab) {
  const name = parse(addressOf(tab.url))?.hostname.replace(/^www\./, '') || tabTitle(tab);
  return (/[\p{L}\p{N}]/u.exec(name)?.[0] ?? '?').toUpperCase();
}

'use strict';
/*
 * Reads the wait shown on a waiting-room page (the "Estimated time to enter" of a store's virtual queue, or the
 * countdown of a queue that has not started yet), so the launcher can show it on that browser's tile.
 *
 * Only pages on the listed stores are read, and only their visible text. Nothing is clicked, sent or changed.
 */

// costco.com and its waiting room (wr.costco.com), plus the other Costco sites. Local addresses are there for the
// fake waiting room used for testing, and cannot be reached by any website.
const STORES = ['costco.com', 'costco.ca', 'costco.co.uk'];
const LOCAL = ['localhost', '127.0.0.1'];

function isWatched(url) {
  let host;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    host = parsed.hostname.toLowerCase();
  } catch {
    return false;
  }
  if (LOCAL.includes(host)) return true;
  return STORES.some((store) => host === store || host.endsWith(`.${store}`));
}

// Runs in an isolated world, so the page's own scripts cannot change what it sees. Returns text only.
const READ_PAGE = `(() => {
  const body = document.body;
  if (!body) return '';
  const text = body.innerText || body.textContent || '';
  return text.length > 6000 ? text.slice(0, 6000) : text;
})()`;

const clean = (value) => value.replace(/\s+/g, ' ').trim();

/**
 * @returns {null | {kind: 'wait', text: string} | {kind: 'early', seconds: number, starts: string|null}}
 * 'wait': in the queue; text is the site's own estimate, such as "20 minutes" or "more than an hour".
 * 'early': the queue has not started; seconds until it does.
 * 'turn': the queue has let this browser in.
 */
function parseQueue(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  const text = raw.replace(/\r/g, '');

  // Let in: the waiting room says so before it sends the browser on to the store.
  if (/\bit['’]?s your turn\b|you['’]?re (?:now )?being redirected|you have \d+ minutes to complete your purchase/i.test(text)
    && !/when it['’]?s your turn/i.test(text)) return { kind: 'turn' };

  const wait = /(?:estimated time to enter|estimated wait time(?: is)?|your estimated wait time is)\s*:?[ \t]*\n?[ \t]*([^\n]{1,60})/i.exec(text);
  if (wait) {
    const value = clean(wait[1]).replace(/[.!]+$/, '');
    if (value && value.length <= 40 && /[a-z0-9]/i.test(value)) return { kind: 'wait', text: value };
  }

  if (/you['’]?re early|queue (?:for this product )?will (?:begin|start|open)|event will begin/i.test(text)) {
    const h = /(\d{1,3})\s*hours?/i.exec(text);
    const m = /(\d{1,3})\s*minutes?/i.exec(text);
    const s = /(\d{1,2})\s*seconds?/i.exec(text);
    const starts = /(?:event|queue) will (?:begin|start|open) at\s*:?\s*([^\n]{1,30})/i.exec(text);
    if (h || m || s) {
      const seconds = (Number(h?.[1] ?? 0) * 3600) + (Number(m?.[1] ?? 0) * 60) + Number(s?.[1] ?? 0);
      return { kind: 'early', seconds, starts: starts ? clean(starts[1]) : null };
    }
    if (starts) return { kind: 'early', seconds: null, starts: clean(starts[1]) };
  }
  return null;
}

module.exports = { isWatched, parseQueue, READ_PAGE };

'use strict';
const $ = (id) => document.getElementById(id);
const OPENABLE = new Set(['http:', 'https:', 'file:']);

function parse(text) {
  try {
    const url = new URL(text);
    return OPENABLE.has(url.protocol) ? url : null;
  } catch { return null; }
}

function place(url) {
  if (url.protocol === 'file:') return 'File on this computer';
  const path = url.pathname === '/' ? '' : url.pathname;
  return url.host.replace(/^www\./, '') + path;
}

function open(url) {
  // Chromium does not let any page open a file address. The address bar can.
  if (url.protocol === 'file:') {
    $('q').value = url.href;
    $('q').select();
    $('note').textContent = 'Files open from the address bar. Copy this address and paste it there.';
    return;
  }
  location.assign(url.href);
}

function row(link) {
  const url = parse(link.url);
  if (!url) return null;
  const item = document.createElement('li');
  const a = document.createElement('a');
  const label = document.createElement('span');
  const where = document.createElement('span');
  a.href = url.href;
  label.className = 'label';
  label.dir = 'auto';
  label.textContent = link.label || place(url);
  where.className = 'where';
  where.textContent = place(url);
  a.append(label, where);
  if (url.protocol === 'file:') a.addEventListener('click', (e) => { e.preventDefault(); open(url); });
  item.append(a);
  return item;
}

let shown = '';
async function refresh() {
  let links;
  try {
    links = (await (await fetch('data.json')).json()).links;
  } catch { return; }
  const key = JSON.stringify(links);
  if (key === shown) return;
  shown = key;
  const rows = links.map(row).filter(Boolean);
  $('links').replaceChildren(...rows);
  $('saved').hidden = rows.length === 0;
  $('empty').hidden = rows.length > 0;
}

$('go').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('q').value.trim();
  if (!text) { $('q').focus(); return; }
  $('note').textContent = '';
  try {
    const answer = await (await fetch(`resolve?q=${encodeURIComponent(text)}`)).json();
    const url = answer.url && parse(answer.url);
    if (url) open(url);
    else $('note').textContent = answer.error || 'That address cannot be opened.';
  } catch {
    $('note').textContent = 'That did not work. Type it in the address bar above instead.';
  }
});
$('q').addEventListener('input', () => { $('note').textContent = ''; });

document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
refresh();

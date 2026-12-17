'use strict';
// On a Mac the window buttons sit on the left, and Cmd does what Ctrl does here.
if (/^Mac/i.test(navigator.platform)) document.documentElement.classList.add('mac');
if (/^Mac/i.test(navigator.platform)) {
  // Tooltips name the Mac's keys.
  addEventListener('DOMContentLoaded', () => {
    for (const node of document.querySelectorAll('[title*="Ctrl+"]')) node.title = node.title.replaceAll('Ctrl+', '⌘');
  });
}
const ui = window.browserUI;
const $ = (id) => document.getElementById(id);
const run = (name, payload) => Promise.resolve(ui.command(name, payload)).catch((e) => console.error(name, e));
const setIcon = (button, id) => button.querySelector('use').setAttribute('href', `#i-${id}`);
const composing = (e) => e.isComposing || e.keyCode === 229;

let state = null;
const activeTab = () => state?.tabs.find((t) => t.id === state.activeId);

/* ---------- profile ---------- */

function inkOn(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.18 ? 'dark' : 'light';
}

function renderProfile({ name, color }) {
  $('profile-name').textContent = name;
  if (!/^#[0-9a-f]{6}$/i.test(color)) return;
  document.documentElement.style.setProperty('--profile', color);
  $('profile').dataset.ink = inkOn(color);
  $('jump').dataset.ink = inkOn(color);
}

/* ---------- go to browser (Tabs layout) ---------- */

const jump = { box: $('jump'), input: $('jump-number'), of: $('jump-of'), shown: null, timer: 0, sent: 0, held: null };
const numbered = () => (state?.browsers ?? []).filter((b) => Number.isInteger(b.number));

function renderJump() {
  jump.box.hidden = !state.mixed;
  if (!state.mixed) return;
  const list = numbered();
  const current = state.profile.number;
  jump.of.textContent = list.length ? `/ ${list.at(-1).number}` : '';
  jump.box.title = state.profile.name;
  // While typing or holding an arrow the box shows the user's number, not the one the window last reported.
  if (document.activeElement !== jump.input && !jump.held) {
    jump.shown = current;
    jump.input.value = current ?? '';
  }
}

function goTo(number, { quiet = false } = {}) {
  const target = numbered().find((b) => b.number === number);
  if (!target) return false;
  jump.shown = number;
  jump.input.value = number;
  if (!quiet && target.id !== state.profile.id) run('selectProfile', { id: target.id });
  return true;
}

/** The next browser up or down from `from` that is in this window, wrapping round at the ends. */
function stepFrom(from, direction) {
  const list = numbered().map((b) => b.number);
  if (!list.length) return null;
  if (direction > 0) return list.find((n) => n > from) ?? list[0];
  return list.findLast((n) => n < from) ?? list.at(-1);
}

function wrong() {
  const label = jump.input.parentElement;
  delete label.dataset.wrong;
  void label.offsetWidth; // restart the shake
  label.dataset.wrong = '';
  setTimeout(() => { delete label.dataset.wrong; }, 600);
}

jump.input.addEventListener('focus', () => jump.input.select());
jump.input.addEventListener('beforeinput', (e) => {
  if (e.data && /\D/.test(e.data)) e.preventDefault();
});
jump.input.addEventListener('keydown', (e) => {
  if (composing(e)) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    const number = Number(jump.input.value);
    if (!jump.input.value || !goTo(number)) { wrong(); jump.input.select(); return; }
    jump.input.select();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    jump.input.value = state.profile.number ?? '';
    jump.input.blur();
  } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    const next = stepFrom(jump.shown ?? state.profile.number ?? 0, e.key === 'ArrowUp' ? 1 : -1);
    if (next !== null) { goTo(next); jump.input.select(); }
  }
});
jump.input.addEventListener('blur', () => { jump.input.value = state?.profile.number ?? ''; });

// Holding an arrow repeats, faster the longer it is held. The window switches at most every 60 ms while held,
// and always to the last number on release.
function hold(button, direction) {
  const step = (quiet) => {
    const next = stepFrom(jump.shown ?? state.profile.number ?? 0, direction);
    if (next === null) return;
    const now = performance.now();
    goTo(next, { quiet: quiet && now - jump.sent < 60 });
    if (!quiet || now - jump.sent >= 60) jump.sent = now;
  };
  const release = () => {
    if (jump.held !== button) return;
    clearTimeout(jump.timer);
    delete button.dataset.held;
    jump.held = null;
    if (jump.shown !== state.profile.number) goTo(jump.shown);
  };
  button.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    try { button.setPointerCapture(e.pointerId); } catch { /* a pointer that is already gone */ }
    jump.held = button;
    button.dataset.held = '';
    step(false);
    const started = performance.now();
    const again = () => {
      const heldFor = performance.now() - started;
      step(true);
      jump.timer = setTimeout(again, heldFor > 2500 ? 25 : heldFor > 1200 ? 60 : 130);
    };
    jump.timer = setTimeout(again, 380);
  });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) button.addEventListener(type, release);
  button.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    const next = stepFrom(jump.shown ?? state.profile.number ?? 0, direction);
    if (next !== null) goTo(next);
  });
}
hold($('jump-prev'), -1);
hold($('jump-next'), 1);

/* ---------- tabs ---------- */

const list = $('tabs');
const views = new Map();
let drag = null;
let lastActive = null;
let closedByKey = false;

function createTab(id) {
  const root = $('tab').content.firstElementChild.cloneNode(true);
  const q = (s) => root.querySelector(s);
  const view = { root, id, pick: q('.pick'), img: q('img'), letter: q('.letter'), name: q('.name'), who: q('.who'), sound: q('.sound'), hold: q('.hold'), data: null };
  view.img.addEventListener('error', () => { view.img.hidden = true; view.letter.hidden = false; });
  view.sound.addEventListener('click', () => run('toggleMute', { id }));
  q('.shut').addEventListener('click', () => { holdWidths(); run('closeTab', { id }); });
  view.hold.addEventListener('click', () => { holdWidths(); run('holdTab', { id }); });
  // The mouse selects on press (onTabDown). This is for the keyboard and assistive technology.
  view.pick.addEventListener('click', (e) => { if (e.detail === 0) run('selectTab', { id }); });
  view.pick.addEventListener('keydown', (e) => onTabKey(e, id));
  root.addEventListener('pointerdown', (e) => onTabDown(e, view));
  root.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); }); // no autoscroll
  root.addEventListener('auxclick', (e) => { if (e.button === 1) { holdWidths(); run('closeTab', { id }); } });
  root.addEventListener('contextmenu', (e) => { e.preventDefault(); run('tabMenu', { id }); });
  return view;
}

function updateTab(view, tab) {
  const old = view.data;
  view.data = tab;
  const active = tab.id === state.activeId;
  view.root.classList.toggle('active', active);
  view.root.classList.toggle('loading', tab.loading);
  view.pick.setAttribute('aria-selected', String(active));
  view.pick.tabIndex = active ? 0 : -1;

  const title = tabTitle(tab);
  const note = tab.muted ? 'muted' : tab.audible ? 'playing sound' : '';
  if (view.name.textContent !== title) view.name.textContent = title;
  // In the Tabs layout every tab is its own browser, so it says which one, in its colour.
  const who = tab.profile?.name ?? '';
  view.who.hidden = !who;
  if (view.who.textContent !== who) view.who.textContent = who;
  const color = /^#[0-9a-f]{6}$/i.test(tab.profile?.color ?? '') ? tab.profile.color : '';
  if (view.root.style.getPropertyValue('--tab-profile') !== color) view.root.style.setProperty('--tab-profile', color);
  view.pick.setAttribute('aria-label', [who, title, tab.loading && 'loading', note].filter(Boolean).join(', '));
  const parts = tidyAddress(addressOf(tab.url));
  view.pick.title = [...new Set([who && `Browser: ${who}`, title, parts && parts.sub + parts.domain, note])].filter(Boolean).join('\n');

  // Any web page can be held; the launcher's own pages cannot.
  view.hold.hidden = !/^https?:/i.test(tab.url ?? '');
  view.sound.hidden = !(tab.audible || tab.muted);
  view.sound.title = tab.muted ? 'Unmute tab' : 'Mute tab';
  setIcon(view.sound, tab.muted ? 'muted' : 'sound');

  if (!old || old.favicon !== tab.favicon || old.url !== tab.url || old.title !== tab.title) {
    // Only pictures handed over by the app are shown. A remote one would be fetched outside the profile.
    const internal = tab.url.startsWith('pokepings:');
    const src = internal ? '../shared/img/logo-96.png' : /^data:image\//.test(tab.favicon ?? '') ? tab.favicon : '';
    view.letter.textContent = tabLetter(tab);
    if (view.img.getAttribute('src') !== src) {
      view.letter.hidden = Boolean(src);
      view.img.hidden = !src;
      view.img.setAttribute('src', src);
    }
  }
}

function showActive() {
  views.get(state?.activeId)?.root.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function renderTabs() {
  if (drag?.moving) return; // drawn again when the drag ends
  const ids = new Set(state.tabs.map((t) => t.id));
  for (const [id, view] of views) {
    if (ids.has(id)) continue;
    view.root.remove();
    views.delete(id);
  }
  state.tabs.forEach((tab, i) => {
    let view = views.get(tab.id);
    if (!view) views.set(tab.id, view = createTab(tab.id));
    updateTab(view, tab);
    const there = list.children[i] ?? null;
    if (there === view.root) return;
    if (view.root.isConnected) list.moveBefore(view.root, there); // keeps focus and the spinner's phase
    else list.insertBefore(view.root, there);
  });
  const held = list.classList.contains('held') ? parseFloat(list.style.getPropertyValue('--held')) : 0;
  list.style.setProperty('--basis', `${held ? ids.size * held + Math.max(0, 128 - held) : ids.size * 208}px`);
  if (closedByKey && document.activeElement === document.body) {
    closedByKey = false;
    views.get(state.activeId)?.pick.focus();
  }
  if (lastActive !== state.activeId) {
    lastActive = state.activeId;
    showActive();
  }
}

function onTabKey(e, id) {
  const at = state.tabs.findIndex((t) => t.id === id);
  const step = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: state.tabs.length - 1 }[e.key];
  if (step !== undefined && !e.ctrlKey && !e.altKey && !e.metaKey) {
    // Arrows only move focus; Enter or Space selects, because showing a tab can start a page loading.
    e.preventDefault();
    const next = views.get(state.tabs[step]?.id);
    next?.pick.focus();
    next?.root.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  } else if (e.key === 'Delete') {
    e.preventDefault();
    closedByKey = true;
    run('closeTab', { id });
  } else if ((e.ctrlKey || e.metaKey) && e.shiftKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
    e.preventDefault();
    const to = at + (e.key === 'ArrowLeft' ? -1 : 1);
    if (to >= 0 && to < state.tabs.length) run('moveTab', { id, index: to });
  }
}

// While the pointer stays on the strip after a close, widths do not change, so the next close button is under it.
function holdWidths() {
  const all = [...views.values()];
  const ordinary = all.find((v) => !v.root.classList.contains('active')) ?? all[0];
  list.style.setProperty('--held', `${ordinary.root.getBoundingClientRect().width}px`);
  list.classList.add('held');
}
function releaseWidths() {
  if (!list.classList.contains('held')) return;
  list.classList.remove('held');
  renderTabs();
}
$('strip').addEventListener('pointerleave', releaseWidths);
addEventListener('resize', releaseWidths);

list.addEventListener('wheel', (e) => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) list.scrollLeft += e.deltaY;
}, { passive: true });
new ResizeObserver(showActive).observe(list);

/* Drag to reorder. Positions are measured once, then only transforms change until the drop. */

function onTabDown(e, view) {
  if (e.button !== 0 || e.target.closest('.sound, .shut, .hold')) return;
  if (view.id !== state.activeId) run('selectTab', { id: view.id });
  drag = { view, pointerId: e.pointerId, startX: e.clientX, x: e.clientX, moving: false };
}

function beginMove() {
  const order = state.tabs.map((t) => views.get(t.id));
  drag.from = drag.to = order.indexOf(drag.view);
  if (drag.from < 0) { drag = null; return; }
  drag.boxes = order.map(({ root }) => ({ root, left: root.offsetLeft, width: root.offsetWidth }));
  drag.startScroll = list.scrollLeft;
  drag.moving = true;
  drag.view.root.setPointerCapture(drag.pointerId);
  drag.view.root.classList.add('dragged');
  list.classList.add('sorting');
  requestAnimationFrame(edgeScroll);
}

function trackMove() {
  const { boxes, from } = drag;
  const me = boxes[from];
  const last = boxes.at(-1);
  const wanted = drag.x - drag.startX + list.scrollLeft - drag.startScroll;
  const dx = Math.max(boxes[0].left - me.left, Math.min(last.left + last.width - me.width - me.left, wanted));
  const left = me.left + dx;
  const right = left + me.width;
  let to = from;
  boxes.forEach((b, i) => {
    if (i === from) return;
    const after = i > from;
    const middle = b.left + b.width / 2;
    const passed = after ? right > middle : left < middle;
    if (passed) to += after ? 1 : -1;
    b.root.style.transform = passed ? `translateX(${after ? -me.width : me.width}px)` : '';
  });
  me.root.style.transform = `translateX(${dx}px)`;
  drag.to = to;
}

function edgeScroll() {
  if (!drag?.moving) return;
  const box = list.getBoundingClientRect();
  const step = drag.x < box.left + 24 ? -6 : drag.x > box.right - 24 ? 6 : 0;
  const before = list.scrollLeft;
  if (step) list.scrollLeft += step;
  if (list.scrollLeft !== before) trackMove();
  requestAnimationFrame(edgeScroll);
}

function endMove(drop) {
  const done = drag;
  drag = null;
  if (!done?.moving) return;
  list.classList.remove('sorting');
  done.view.root.classList.remove('dragged');
  for (const b of done.boxes) b.root.style.transform = '';
  const { id } = done.view;
  const at = state.tabs.findIndex((t) => t.id === id);
  if (drop && at >= 0 && done.to !== done.from) {
    const index = Math.min(done.to, state.tabs.length - 1);
    const tabs = [...state.tabs];
    tabs.splice(index, 0, ...tabs.splice(at, 1));
    state = { ...state, tabs }; // shown at once; the next push from main confirms it
    run('moveTab', { id, index });
  }
  renderTabs();
}

addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  drag.x = e.clientX;
  if (!drag.moving && Math.abs(drag.x - drag.startX) > 6 && state.tabs.length > 1) beginMove();
  if (drag?.moving) trackMove();
});
addEventListener('pointerup', () => endMove(true));
addEventListener('pointercancel', () => endMove(false));
addEventListener('blur', () => endMove(false));

/* ---------- address field ---------- */

const field = $('url');
const drafts = new Map(); // tab id -> text typed there and not sent yet
let shownTab = null;
let shownUrl = '';
let sent = null;          // { from } while a typed address has been sent and the page has not changed yet
let firstClick = false;

// When the page below has the keyboard, the field is still activeElement here, so that alone is not enough.
const focused = () => document.activeElement === field && document.hasFocus();

function renderAddress() {
  const tab = activeTab();
  if (!tab) return;
  for (const id of drafts.keys()) if (!state.tabs.some((t) => t.id === id)) drafts.delete(id);

  const switched = shownTab !== tab.id;
  const moved = shownUrl !== tab.url;
  if (sent && (switched || tab.url !== sent.from)) sent = null;
  // The page went somewhere else and nobody is typing: the old unsent text means nothing any more.
  if (!switched && moved && !focused()) drafts.delete(tab.id);
  shownTab = tab.id;
  shownUrl = tab.url;

  const text = drafts.get(tab.id) ?? addressOf(tab.url);
  if (!sent && field.value !== text) {
    const reselect = focused() && (switched || (field.selectionStart === 0 && field.selectionEnd === field.value.length));
    field.value = text;
    if (reselect) field.select();
  }
  renderTidy();
}

function renderTidy() {
  const tab = activeTab();
  if (!tab) return;
  const raw = focused() || drafts.has(tab.id) || Boolean(sent);
  const parts = raw ? null : tidyAddress(field.value);
  $('tidy').hidden = !parts;
  field.classList.toggle('covered', Boolean(parts));
  $('tidy-sub').textContent = parts?.sub ?? '';
  $('tidy-domain').textContent = parts?.domain ?? '';
  $('tidy-rest').textContent = parts?.rest ?? '';
  $('insecure').hidden = raw || !isInsecure(tab.url);
}

function focusAddress() {
  field.focus();
  field.select();
}

// The first click selects everything; dragging still selects just the part dragged over.
field.addEventListener('pointerdown', () => { firstClick = !focused(); });
field.addEventListener('focus', () => { renderTidy(); if (!firstClick) field.select(); });
field.addEventListener('click', () => {
  if (firstClick && field.selectionStart === field.selectionEnd) field.select();
  firstClick = false;
});
field.addEventListener('blur', () => {
  field.setSelectionRange(0, 0);
  renderAddress();
});
field.addEventListener('input', () => { sent = null; drafts.set(state.activeId, field.value); });
field.addEventListener('keydown', (e) => {
  const tab = activeTab();
  if (composing(e) || !tab) return;
  if (e.key === 'Escape') {
    const typed = drafts.delete(tab.id);
    field.value = addressOf(tab.url);
    if (typed) field.select();
    else field.blur();
  } else if (e.key === 'Enter') {
    const input = field.value.trim();
    if (!input) return;
    drafts.delete(tab.id);
    const mine = sent = { from: tab.url };
    run('navigate', { input });
    field.blur();
    // Same address again, or the page never changed: go back to showing where the tab really is.
    const settle = () => {
      if (sent !== mine) return;
      if (activeTab()?.loading) { setTimeout(settle, 500); return; }
      sent = null;
      renderAddress();
    };
    setTimeout(settle, 1500);
  }
});
// The space around the text belongs to the field too.
$('address').addEventListener('mousedown', (e) => { if (e.target !== field) { e.preventDefault(); focusAddress(); } });

/* ---------- find ---------- */

const findText = $('find-text');
let findOpen = false;
let findTimer = null;

function renderFind({ open, matches, active }) {
  if (open !== findOpen) {
    findOpen = open;
    $('find').hidden = !open;
    document.body.classList.toggle('finding', open);
    if (open) { findText.focus(); findText.select(); }
  }
  const typed = Boolean(findText.value);
  $('find-count').textContent = !typed ? '' : matches ? `${active} of ${matches}` : 'No matches';
  $('find').classList.toggle('none', typed && !matches);
  for (const id of ['find-prev', 'find-next']) $(id).setAttribute('aria-disabled', String(!matches));
}

function find(forward) {
  clearTimeout(findTimer);
  run('find', { text: findText.value, forward });
}
findText.addEventListener('input', () => {
  clearTimeout(findTimer);
  findTimer = setTimeout(find, 100, true);
});
$('find').addEventListener('keydown', (e) => {
  if (composing(e)) return;
  if (e.key === 'Escape') { clearTimeout(findTimer); run('findClose'); }
  if (e.key === 'Enter' && e.target === findText) find(!e.shiftKey);
});
$('find-next').addEventListener('click', () => { if (state.find.matches) find(true); });
$('find-prev').addEventListener('click', () => { if (state.find.matches) find(false); });
$('find-close').addEventListener('click', () => run('findClose'));

/* ---------- toolbar ---------- */

function renderToolbar() {
  $('back').setAttribute('aria-disabled', String(!state.canGoBack));
  $('forward').setAttribute('aria-disabled', String(!state.canGoForward));
  const loading = Boolean(activeTab()?.loading);
  const reload = $('reload');
  if (reload.dataset.loading !== String(loading)) {
    reload.dataset.loading = String(loading);
    setIcon(reload, loading ? 'close' : 'reload');
    reload.setAttribute('aria-label', loading ? 'Stop loading' : 'Reload');
    reload.title = loading ? 'Stop (Esc)' : `Reload (${document.documentElement.classList.contains('mac') ? '⌘' : 'Ctrl+'}R)`;
  }
  const percent = Math.round(state.zoom <= 5 ? state.zoom * 100 : state.zoom); // 1.1 and 110 both mean 110%
  $('zoom').hidden = !percent || percent === 100;
  $('zoom').textContent = `${percent}%`;
  $('zoom').setAttribute('aria-label', `Zoom ${percent}%. Reset to 100%`);
}

$('back').addEventListener('click', () => { if (state.canGoBack) run('back'); });
$('forward').addEventListener('click', () => { if (state.canGoForward) run('forward'); });
$('reload').addEventListener('click', () => run(activeTab()?.loading ? 'stop' : 'reload'));
$('home').addEventListener('click', () => run('home'));
$('zoom').addEventListener('click', () => run('zoomReset'));
$('launcher').addEventListener('click', () => run('openLauncher'));
$('batch-done').addEventListener('click', () => run('batchDone'));

/** While a queue batch waits for the person, every browser of it shows the Done button that holds the batch. */
function renderBatch() {
  const { batch } = state;
  const button = $('batch-done');
  button.hidden = !batch;
  if (!batch) return;
  const of = button.querySelector('.batch-of');
  const label = `${batch.held}/${batch.total} held`;
  if (of.textContent !== label) of.textContent = label;
  button.querySelector('.batch-say').textContent = batch.auto ? 'Solve the captcha, it holds by itself, or' : 'Solve all captchas, then';
  button.title = batch.auto
    ? 'Once this window is in line it is held in the background by itself and a new one opens. Done holds every window on screen that is past the captcha now.'
    : `Solve the captcha in all ${batch.size} windows, then press Done. They are kept in the queue in the background and the next ones open.`;
}
$('menu').addEventListener('click', () => run('appMenu'));
$('new-tab').addEventListener('click', () => run('newTab', {}));

/* ---------- start ---------- */

function render(next) {
  if (!next) return;
  state = next;
  document.body.classList.toggle('fullscreen', Boolean(state.fullscreen));
  document.body.classList.toggle('mixed', Boolean(state.mixed));
  renderProfile(state.profile);
  renderJump();
  renderTabs();
  renderAddress();
  renderFind(state.find);
  renderToolbar();
  renderBatch();
}

// A dropped file or link must not replace this UI. Dropping text into a field still works.
for (const type of ['dragover', 'drop']) {
  addEventListener(type, (e) => { if (e.target !== field && e.target !== findText) e.preventDefault(); });
}

ui.onState(render);
ui.onFocusAddress(focusAddress);
ui.getState().then((s) => { if (!state) render(s); });

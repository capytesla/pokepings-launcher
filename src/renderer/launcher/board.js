'use strict';
/* The board: one tile per profile, plus a ghost for every profile a launch would still have to create. */
(() => {
  const { $, el, text, attr, show } = PP;
  const board = $('board');
  const scroller = $('board-scroll');
  const tiles = new Map(); // profile id or "ghost-0" -> tile
  let current = null; // the tile that Tab reaches
  let columns = 1;
  let firstRender = true;

  const GAP = 12;
  const SHAPE = 0.68; // height / width, same as in launcher.css
  const WIDEST = 216;
  const NARROWEST = 108; // "Browser 100" still fits in the strip

  function makeTile() {
    // The number at the end of a name is what tells tiles apart, so it is never the part that gets cut off.
    const stem = el('span', { className: 'tile-stem' });
    const tail = el('span', { className: 'tile-tail' });
    const name = el('span', { className: 'tile-name' }, stem, tail);
    const title = el('span', { className: 'tile-title' });
    const meta = el('span', { className: 'tile-meta' });
    // The waiting room's own progress bar, with Costco's hot dog running along it.
    const dog = el('span', { className: 'glizzy-dog', textContent: '\u{1F32D}' });
    const fill = el('span', { className: 'glizzy-fill' });
    const glizzy = el('span', { className: 'glizzy', hidden: true }, fill, dog);
    const main = el('button', { type: 'button', className: 'tile-main', tabIndex: -1 },
      el('span', { className: 'tile-strip' }, name, el('span', { className: 'orb' })),
      el('span', { className: 'tile-page' }, title, glizzy, meta));
    const front = PP.iconButton('front', 'Bring to front', { tabIndex: -1 });
    const reload = PP.iconButton('reload', 'Reload', { tabIndex: -1 });
    const close = PP.iconButton('close', 'Close', { tabIndex: -1 });
    const copy = PP.iconButton('copy', 'Copy queue link', { tabIndex: -1 });
    const out = PP.iconButton('out', 'Open the queue link in your own browser', { tabIndex: -1 });
    const actions = el('span', { className: 'tile-actions' }, copy, out, front, reload, close);
    const node = el('li', { className: 'tile' }, main, el('span', { className: 'ping' }), actions);
    const tile = { node, main, name, stem, tail, title, meta, actions, buttons: [copy, out, front, reload, close], glizzy, copy, out, front, reload, close, key: null, seen: '', status: 'idle', error: '' };

    main.addEventListener('click', () => activate(tile));
    main.addEventListener('focus', () => makeCurrent(tile));
    front.addEventListener('click', () => run(tile, () => (tile.status === 'held' ? PP.api.showHeld(tile.key) : PP.api.focusBrowser(tile.key))));
    reload.addEventListener('click', () => run(tile, () => PP.api.reloadBrowser(tile.key)));
    close.addEventListener('click', () => {
      main.focus();
      run(tile, () => (tile.status === 'held' ? PP.api.dropHeld(tile.key) : PP.api.closeBrowser(tile.key)));
    });
    copy.addEventListener('click', () => run(tile, async () => { await PP.api.copyHeldLink(tile.key); PP.say('Queue link copied'); }));
    out.addEventListener('click', () => run(tile, () => PP.api.openHeldExternal(tile.key)));
    node.addEventListener('animationend', (e) => { if (e.animationName === 'ping') node.classList.remove('pinging'); });
    node.tile = tile;
    return tile;
  }

  const isOpen = (tile) => tile.status === 'open' || tile.status === 'crashed' || tile.status === 'held';

  async function activate(tile) {
    if (tile.status === 'opening') return;
    if (tile.status === 'held') {
      await run(tile, () => PP.api.showHeld(tile.key));
      return;
    }
    if (tile.ghost === undefined) {
      await run(tile, () => (isOpen(tile) ? PP.api.focusBrowser(tile.key) : PP.api.openBrowser(tile.key)));
      return;
    }
    // A ghost has no profile yet: make every one up to it, then open the one that was clicked.
    const known = new Set(PP.state.profiles.map((p) => p.id));
    const wanted = tile.ghost;
    await run(tile, async () => {
      await PP.api.createProfiles(wanted + 1);
      const made = (await PP.api.getState()).profiles.filter((p) => !known.has(p.id));
      if (made.length) await PP.api.openBrowser(made.at(-1).id);
    });
  }

  // A failure is shown inside the tile it belongs to until the next action or a change of status.
  async function run(tile, action) {
    tile.error = '';
    try {
      await action();
    } catch (error) {
      tile.error = PP.message(error);
      tile.errorStatus = tile.status;
      PP.say(`${tile.name.textContent}: ${tile.error}`);
    }
    PP.renderBoard();
  }

  function makeCurrent(tile) {
    if (current === tile) return;
    if (current) setReachable(current, false);
    current = tile;
    if (tile) setReachable(tile, true);
  }
  function setReachable(tile, yes) {
    tile.main.tabIndex = yes ? 0 : -1;
    for (const button of tile.buttons) button.tabIndex = yes && isOpen(tile) ? 0 : -1;
  }

  board.addEventListener('keydown', (e) => {
    const node = e.target.closest('.tile');
    if (!node || e.ctrlKey || e.altKey || e.metaKey) return;
    const all = [...board.children];
    const index = all.indexOf(node);
    const to = {
      ArrowLeft: index - 1, ArrowRight: index + 1, ArrowUp: index - columns, ArrowDown: index + columns,
      Home: 0, End: all.length - 1,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    const target = all[to]?.tile;
    if (!target) return;
    makeCurrent(target);
    target.main.focus();
  });

  /* The whole board stays in view for as long as the tiles remain readable; after that it scrolls. */
  function fit() {
    const count = board.children.length;
    if (!count || !scroller.clientWidth) return;
    const width = scroller.clientWidth - 48;
    const height = scroller.clientHeight - 28;
    const widthFor = (n) => Math.min(WIDEST, Math.floor((width - GAP * (n - 1)) / n));
    let best = 1;
    for (let n = 1; widthFor(n) >= NARROWEST; n++) {
      best = n;
      const w = widthFor(n);
      const rows = Math.ceil(count / n);
      // Widest size first fills the row, then more columns only when the rows no longer fit.
      const roomForMore = w === WIDEST && n < count && widthFor(n + 1) === WIDEST;
      if (!roomForMore && rows * w * SHAPE + (rows - 1) * GAP <= height) break;
    }
    columns = best;
    const w = widthFor(best);
    board.style.setProperty('--columns', best);
    attr(board, 'data-size', w >= 168 ? 'l' : w >= 124 ? 'm' : 's');
  }
  new ResizeObserver(fit).observe(scroller);

  /* Names and colours the store will give to the profiles it creates. */
  function ghostLook(state, count) {
    if (!count) return [];
    const names = new Set(state.profiles.map((p) => p.name.toLowerCase()));
    const uses = new Map(PP.COLORS.map(([c]) => [c, 0]));
    for (const p of state.profiles) uses.set(p.color, (uses.get(p.color) ?? 0) + 1);
    const look = [];
    for (let number = 1; look.length < count; number++) {
      if (names.has(`browser ${number}`)) continue;
      const color = PP.COLORS.reduce((best, [c]) => (uses.get(c) < uses.get(best) ? c : best), PP.COLORS[0][0]);
      uses.set(color, uses.get(color) + 1);
      look.push({ name: `Browser ${number}`, color });
    }
    return look;
  }

  /** The wait a store's waiting room shows in this browser, if it is on one. */
  function queueText(queue) {
    if (queue?.kind === 'check') return ['Solve the captcha', 'waiting for you to solve the captcha'];
    if (queue?.kind === 'turn') return ['Let in!', 'let in by the queue'];
    if (queue?.kind === 'wait') return [`In queue: ${queue.text}`, `in the queue, estimated time to enter ${queue.text}`];
    if (queue?.kind !== 'early') return null;
    if (!Number.isFinite(queue.endsAt)) {
      return queue.starts ? [`Queue opens at ${queue.starts}`, `queue opens at ${queue.starts}`] : ['Queue not open yet', 'queue not open yet'];
    }
    const left = Math.max(0, Math.round((queue.endsAt - Date.now()) / 1000));
    if (!left) return ['Queue opening now', 'queue opening now'];
    const h = Math.floor(left / 3600);
    const m = Math.floor((left % 3600) / 60);
    const s = String(left % 60).padStart(2, '0');
    const clock = h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
    return [`Queue opens in ${clock}`, `queue opens in ${h ? `${h} hours ` : ''}${m} minutes ${Number(s)} seconds`];
  }

  const since = (at) => {
    const s = Math.max(0, Math.round((Date.now() - at) / 1000));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}` : `${m}:${String(s % 60).padStart(2, '0')}`;
  };

  function describe(status, next, profile, browser, link) {
    if (status === 'held') {
      if (browser.turn) return ['Let in! Click to open', 'let in by the queue, click to open it'];
      if (browser.crashed) return ['Page stopped, click to open', 'held page stopped working'];
      const queue = queueText(browser.queue);
      if (queue) return queue;
      return [browser.title || 'Held', `held, ${browser.title || 'page'}`];
    }
    if (status === 'open' && browser.queue) {
      const queue = queueText(browser.queue);
      if (queue) return queue;
    }
    switch (status) {
      case 'queued': return ['Waiting', 'waiting to open'];
      case 'opening': return ['Opening', 'opening'];
      case 'crashed': return ['Stopped working, reload it', 'stopped working'];
      case 'open': return [browser.title || 'Loading', `open, ${browser.title || 'loading'}`];
    }
    if (profile.paused) return ['Paused', 'paused'];
    const host = PP.host(profile.link ?? (next ? link : ''));
    return [host, next ? `opens next${host ? `, ${host}` : ''}` : 'closed'];
  }

  function paint(tile, { profile, browser, next, ghost, link }) {
    const status = browser?.status ?? 'idle';
    if (tile.error && tile.errorStatus !== status) tile.error = '';
    let [shown, spoken] = describe(status, next, profile, browser, link);
    if (tile.error) shown = spoken = tile.error;
    const tabs = status === 'held' ? `Held ${since(browser.heldAt)}` : browser?.tabs > 1 ? `${browser.tabs} tabs` : '';
    const loading = status === 'open' && browser.loading;
    tile.ghost = ghost;

    const progress = (status === 'open' || status === 'held') && Number.isFinite(browser.queue?.progress) ? browser.queue.progress : null;
    const seen = [status, next, ghost !== undefined, profile.name, profile.color, shown, spoken, tabs, loading, profile.paused, tile.error, browser?.turn, browser?.near, progress].join('\n');
    if (seen === tile.seen) return;
    tile.seen = seen;

    if (status === 'open' && tile.status !== 'open' && !firstRender) tile.node.classList.add('pinging');
    tile.status = status;
    const { node } = tile;
    attr(node, 'data-status', status);
    attr(node, 'data-next', next && status === 'idle' ? '' : null);
    attr(node, 'data-ghost', ghost !== undefined ? '' : null);
    attr(node, 'data-loading', loading ? '' : null);
    attr(node, 'data-error', tile.error ? '' : null);
    attr(node, 'data-paused', profile.paused ? '' : null);
    attr(node, 'data-queue', (status === 'open' || status === 'held') && browser.queue ? browser.queue.kind : null);
    attr(node, 'data-turn', status === 'held' && browser.turn ? '' : null);
    attr(node, 'data-near', status === 'held' && browser.near && !browser.turn ? '' : null);
    if (status === 'held' && browser.turn && !tile.turned && !firstRender) node.classList.add('pinging');
    tile.turned = status === 'held' && browser.turn;
    show(tile.glizzy, progress !== null);
    if (progress !== null) {
      tile.glizzy.style.setProperty('--p', `${progress}%`);
      attr(tile.glizzy, 'title', `${progress}% through the queue`);
    }
    show(tile.copy, status === 'held');
    show(tile.out, status === 'held');
    show(tile.reload, status !== 'held');
    attr(tile.front, 'aria-label', status === 'held' ? 'Open in a browser' : 'Bring to front');
    attr(tile.front, 'title', status === 'held' ? 'Open in a browser' : 'Bring to front');
    attr(tile.close, 'aria-label', status === 'held' ? 'Drop this queue' : 'Close');
    attr(tile.close, 'title', status === 'held' ? 'Drop this queue' : 'Close');
    node.style.setProperty('--c', profile.color);
    const [, start, number] = /^(.*?)(\s*\d+)?$/s.exec(profile.name);
    text(tile.stem, start);
    text(tile.tail, number ?? '');
    text(tile.title, shown);
    text(tile.meta, tabs);
    attr(tile.main, 'aria-label', `${profile.name}, ${spoken}${progress !== null ? `, ${progress} percent through` : ''}${tabs ? `, ${tabs}` : ''}`);
    attr(tile.main, 'title', shown ? `${profile.name}\n${shown}` : profile.name);
    show(tile.actions, isOpen(tile));
    if (tile === current) setReachable(tile, true);
  }

  // A queue that has not opened yet counts down on its tile every second.
  setInterval(() => {
    if (Object.values(PP.state?.browsers ?? {}).some((b) => b?.queue?.kind === 'early' || b?.status === 'held')) PP.renderBoard();
  }, 1000);

  /** Minutes in a wait as the waiting room words it, or Infinity. */
  function minutes(text) {
    if (typeof text !== 'string') return Infinity;
    if (/less than a minute/i.test(text)) return 0;
    if (/more than an hour/i.test(text)) return 90;
    const h = /(\d+)\s*hours?/i.exec(text);
    const m = /(\d+)\s*min/i.exec(text);
    return h || m ? Number(h?.[1] ?? 0) * 60 + Number(m?.[1] ?? 0) : Infinity;
  }

  /**
   * Browsers in a queue go first, closest to the front first: let in, then by the waiting room's progress, then by
   * its time estimate. Everything else keeps the order of the profile list.
   */
  function closeness(browser) {
    if (!browser || (browser.status !== 'open' && browser.status !== 'held')) return null;
    if (browser.turn || browser.queue?.kind === 'turn') return [0, 0, 0];
    if (browser.queue?.kind !== 'wait') return null;
    const progress = Number.isFinite(browser.queue.progress) ? browser.queue.progress : -1;
    return [1, -progress, minutes(browser.queue.text)];
  }
  function byCloseness(a, b) {
    const x = closeness(a.browser);
    const y = closeness(b.browser);
    if (!x || !y) return (x ? -1 : 0) + (y ? 1 : 0);
    for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
    return 0;
  }

  PP.renderBoard = () => {
    const { state } = PP;
    const launching = state.launch.active;
    const plan = PP.plan(state, PP.draft.count);
    const items = [
      ...state.profiles.map((profile) => ({
        key: profile.id, profile, browser: state.browsers[profile.id], next: !launching && plan.next.has(profile.id),
      })),
      ...ghostLook(state, launching ? 0 : plan.ghosts).map((profile, i) => ({ key: `ghost-${i}`, profile, next: true, ghost: i })),
    ];
    // Stable, so tiles with no queue keep their places among themselves.
    items.sort(byCloseness);

    const wanted = new Set(items.map((i) => i.key));
    const spare = [...tiles.keys()].filter((key) => key.startsWith('ghost-'));
    let changed = false;
    for (const item of items) {
      if (tiles.has(item.key)) continue;
      // A ghost turns into the profile that was made for it, so the tile does not blink.
      const ghost = item.ghost === undefined ? spare.shift() : undefined;
      const tile = ghost ? tiles.get(ghost) : makeTile();
      if (ghost) tiles.delete(ghost);
      tile.key = item.key;
      tiles.set(item.key, tile);
      changed = true;
    }
    for (const [key, tile] of tiles) {
      if (wanted.has(key)) continue;
      const neighbour = tile.node.contains(document.activeElement) ? tile.node.previousElementSibling : null;
      if (tile === current) makeCurrent(null);
      tile.node.remove();
      tiles.delete(key);
      neighbour?.tile.main.focus();
      changed = true;
    }
    items.forEach((item, i) => {
      const { node } = tiles.get(item.key);
      paint(node.tile, { ...item, link: PP.draft.url });
      const there = board.children[i] ?? null;
      if (there === node) return;
      if (node.isConnected) board.moveBefore(node, there);
      else board.insertBefore(node, there);
    });
    if (!current && board.firstElementChild) makeCurrent(board.firstElementChild.tile);
    if (changed) fit();
    renderBar(state, plan, launching);
    firstRender = false;
  };

  const legendItem = (kind, label) => el('span', { className: 'legend-item' }, el('span', { className: `orb ${kind}` }), label);
  let legendSeen = '';
  function renderBar(state, plan, launching) {
    const all = Object.values(state.browsers);
    const open = all.filter((b) => b.status === 'open').length;
    const crashed = all.filter((b) => b.status === 'crashed').length;
    const held = all.filter((b) => b.status === 'held').length;
    const waiting = all.length - open - crashed - held;
    const next = launching ? 0 : plan.opens;
    const seen = [open, crashed, waiting, next, held].join();
    if (seen !== legendSeen) {
      legendSeen = seen;
      $('legend').replaceChildren(...[
        open && legendItem('on', `${open} open`),
        crashed && legendItem('bad', `${crashed} stopped`),
        held && legendItem('ring', `${held} held`),
        waiting && legendItem('ring', `${waiting} to go`),
        next && legendItem('ring', open + crashed ? `${next} next` : `${next} will open`),
      ].filter(Boolean));
    }
    show($('group'), open + crashed > 0);
  }

  /* Follow the launch when the board is too long to fit, unless the user is looking around in it. */
  let touchedAt = 0;
  for (const type of ['wheel', 'pointerdown', 'keydown']) scroller.addEventListener(type, () => { touchedAt = Date.now(); }, { passive: true });
  PP.followLaunch = () => {
    if (Date.now() - touchedAt > 4000) board.querySelector('[data-status="opening"]')?.scrollIntoView({ block: 'nearest' });
  };

  const error = $('board-error');
  const onAll = (id, action) => $(id).addEventListener('click', () => PP.attempt(action, error));
  onAll('all-reload', () => PP.api.reloadAll());
  onAll('all-front', () => PP.api.focusAll());
  onAll('all-arrange', () => PP.api.arrange(PP.draft.layout, PP.draft.displayId));
  $('all-send').addEventListener('click', async () => {
    const link = await PP.checkLink();
    if (link && await PP.attempt(() => PP.api.navigateAll(link), error)) PP.say('Link sent to every open browser');
  });
  $('all-close').addEventListener('click', async () => {
    const count = PP.openCount(PP.state);
    if (PP.state.settings.confirmCloseAll && !await PP.confirm(`Close ${PP.browsers(count)}?`,
      'Logins stay saved. The pages that are open now are lost.', count === 1 ? 'Close it' : `Close all ${count}`)) return;
    PP.attempt(() => PP.api.closeAll(), error);
  });
})();

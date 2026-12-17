'use strict';
/* Profiles: the board turned into an editable list. Order here is the order they open in. */
(() => {
  const { $, el, text, attr, show } = PP;
  const view = $('profiles');
  const list = $('rows');
  const scroller = $('rows-scroll');
  const error = $('profiles-error');
  const rows = new Map(); // profile id -> row
  const selected = new Set();
  let order = null; // ids in the order shown while a move is being saved
  let anchor = null; // last ticked row, for shift-click ranges
  let busy = null; // { verb: 'Deleting' | 'Clearing', ids: Set } while a delete or clear runs

  const profileOf = (id) => PP.state.profiles.find((p) => p.id === id);
  const ids = () => order ?? PP.state.profiles.map((p) => p.id);
  const nameOf = (id) => profileOf(id)?.name ?? 'Profile';

  /* ---- Rows ---- */

  function makeRow(id) {
    const handle = PP.iconButton('grip', '', { className: 'icon-btn handle' });
    const check = el('input', { type: 'checkbox', className: 'check' });
    const swatch = el('button', { type: 'button', className: 'swatch' });
    const name = el('input', { type: 'text', className: 'cell', maxLength: 60, autocomplete: 'off', spellcheck: false });
    const link = el('input', { type: 'text', className: 'cell mono', inputMode: 'url', autocomplete: 'off', spellcheck: false, placeholder: 'Uses the launch link' });
    const orb = el('span', { className: 'orb' });
    const pause = PP.iconButton('pause', '');
    const clear = PP.iconButton('eraser', '');
    const remove = PP.iconButton('trash', '', { className: 'icon-btn danger' });
    const problem = el('p', { className: 'error row-error', role: 'alert', hidden: true });
    const node = el('li', { className: 'row' }, handle, check, swatch, name, link, orb, pause, clear, remove, problem);
    const row = { id, node, handle, check, swatch, name, link, orb, pause, clear, remove, problem, seen: '' };
    node.row = row;

    const fail = (action) => PP.attempt(action, problem);

    check.addEventListener('click', (e) => {
      const all = ids();
      if (e.shiftKey && anchor && all.includes(anchor)) {
        const [from, to] = [all.indexOf(anchor), all.indexOf(id)].sort((a, b) => a - b);
        for (const each of all.slice(from, to + 1)) check.checked ? selected.add(each) : selected.delete(each);
      } else if (check.checked) selected.add(id);
      else selected.delete(id);
      anchor = id;
      PP.renderProfiles();
    });

    swatch.addEventListener('click', () => openColors(row));

    // Typed text is saved when the field is left or Enter is pressed; Escape puts the saved text back.
    const field = (input, key, read) => {
      input.addEventListener('input', () => { input.edited = true; });
      input.addEventListener('change', async () => {
        const saved = await fail(() => PP.api.updateProfile(id, { [key]: read(input.value) }));
        attr(input, 'aria-invalid', saved ? null : 'true');
        if (!saved) return;
        input.edited = false;
        row.seen = '';
        PP.renderProfiles();
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') input.blur();
        if (e.key !== 'Escape' || !input.edited) return;
        e.stopPropagation();
        input.edited = false;
        attr(input, 'aria-invalid', null);
        PP.showError(problem, null);
        row.seen = '';
        PP.renderProfiles();
      });
    };
    field(name, 'name', (v) => v);
    field(link, 'link', (v) => v.trim() || null);

    pause.addEventListener('click', () => fail(() => PP.api.updateProfile(id, { paused: !profileOf(id).paused })));
    clear.addEventListener('click', () => clearData([id]));
    remove.addEventListener('click', () => removeProfiles([id]));

    handle.addEventListener('pointerdown', (e) => startDrag(e, row));
    handle.addEventListener('keydown', (e) => {
      const to = { ArrowUp: -1, ArrowDown: 1, Home: -Infinity, End: Infinity }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      moveBy(id, to);
    });
    node.addEventListener('keydown', (e) => {
      if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
      e.preventDefault();
      moveBy(id, e.key === 'ArrowUp' ? -1 : 1);
    });
    return row;
  }

  function paint(row, profile, browser) {
    const status = browser?.status ?? 'idle';
    const isSelected = selected.has(profile.id);
    const working = busy?.ids.has(profile.id) ? (PP.state.wiping?.done.includes(profile.id) ? 'done' : 'working') : '';
    const seen = [profile.name, profile.color, profile.link, profile.paused, status, isSelected, working].join('\n');
    if (seen === row.seen) return;
    row.seen = seen;
    const { name } = profile;
    row.node.style.setProperty('--c', profile.color);
    attr(row.node, 'data-paused', profile.paused ? '' : null);
    attr(row.node, 'data-selected', isSelected ? '' : null);
    attr(row.node, 'data-busy', working || null);
    row.node.inert = Boolean(working);
    if (row.check.checked !== isSelected) row.check.checked = isSelected;
    if (!row.name.edited && row.name.value !== name) row.name.value = name;
    if (!row.link.edited && row.link.value !== (profile.link ?? '')) row.link.value = profile.link ?? '';
    attr(row.orb, 'class', `orb ${status === 'open' ? 'on' : status === 'crashed' ? 'bad' : status === 'idle' ? 'off' : 'ring'}`);
    attr(row.orb, 'title', status === 'idle' ? null : status === 'open' ? 'Open' : status === 'crashed' ? 'Stopped working' : 'Opening');
    const label = (node, value) => { attr(node, 'aria-label', value); attr(node, 'title', value); };
    label(row.handle, `Move ${name}. Drag, or use the arrow keys`);
    attr(row.check, 'aria-label', `Select ${name}`);
    label(row.swatch, `Colour of ${name}`);
    attr(row.name, 'aria-label', `Name of ${name}`);
    attr(row.link, 'aria-label', `Own link of ${name}. Empty uses the launch link`);
    label(row.pause, profile.paused ? `Resume ${name}` : `Pause ${name}, so launches skip it`);
    PP.setIcon(row.pause, profile.paused ? 'play' : 'pause');
    attr(row.pause, 'aria-pressed', profile.paused ? 'true' : 'false');
    label(row.clear, `Clear data of ${name}`);
    label(row.remove, `Delete ${name}`);
  }

  PP.renderProfiles = () => {
    if (view.hidden) return;
    const { state } = PP;
    const known = new Set(state.profiles.map((p) => p.id));
    for (const id of selected) if (!known.has(id)) selected.delete(id);
    if (order && (order.length !== known.size || !order.every((id) => known.has(id)))) order = null;

    for (const [id, row] of rows) {
      if (known.has(id)) continue;
      const hadFocus = row.node.contains(document.activeElement);
      const neighbour = row.node.nextElementSibling ?? row.node.previousElementSibling;
      rows.delete(id);
      // Deleted rows fold away instead of vanishing.
      const gone = row.node;
      if (gone.dataset.busy && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        gone.classList.add('leaving');
        gone.addEventListener('animationend', () => gone.remove(), { once: true });
        setTimeout(() => gone.remove(), 600);
      } else {
        gone.remove();
      }
      if (hadFocus) (neighbour?.row.name ?? $('add-count')).focus();
    }
    ids().forEach((id, i) => {
      let row = rows.get(id);
      if (!row) rows.set(id, row = makeRow(id));
      paint(row, profileOf(id), state.browsers[id]);
      const there = list.children[i] ?? null;
      if (there === row.node) return;
      if (row.node.isConnected) list.moveBefore(row.node, there);
      else list.insertBefore(row.node, there);
    });

    const total = state.profiles.length;
    show($('rows-empty'), total === 0);
    show($('row-head'), total > 0);
    text($('profiles-title'), total ? `${PP.profiles(total)}` : 'Profiles');
    const all = $('select-all');
    all.checked = total > 0 && selected.size === total;
    all.indeterminate = selected.size > 0 && selected.size < total;

    const room = PP.MAX - total;
    const add = $('add-count');
    attr(add, 'max', Math.max(1, room));
    add.disabled = $('add-go').disabled = room <= 0;
    attr($('add-go'), 'title', room <= 0 ? `${PP.MAX} is the most you can have` : null);

    const working = Boolean(busy);
    show($('bulk-bar'), selected.size > 0 || working);
    show($('profiles-bar'), selected.size === 0 && !working);
    attr($('bulk-bar'), 'data-busy', working ? '' : null);
    for (const id of ['bulk-pause', 'bulk-clear', 'bulk-delete', 'bulk-none']) show($(id), !working);
    if (working) {
      const done = Math.min(state.wiping?.done.length ?? 0, busy.ids.size);
      text($('bulk-count'), `${busy.verb} ${busy.ids.size === 1 ? nameOf([...busy.ids][0]) : `${done} of ${busy.ids.size}`}…`);
      $('bulk-bar').style.setProperty('--done', `${busy.ids.size ? (done / busy.ids.size) * 100 : 0}%`);
    } else if (selected.size) {
      text($('bulk-count'), `${selected.size} selected`);
      const allPaused = [...selected].every((id) => profileOf(id).paused);
      text($('bulk-pause').lastElementChild, allPaused ? 'Resume' : 'Pause');
      PP.setIcon($('bulk-pause'), allPaused ? 'play' : 'pause');
    }
  };

  /* ---- Selection and actions on several ---- */

  $('select-all').addEventListener('change', (e) => {
    selected.clear();
    if (e.target.checked) for (const id of ids()) selected.add(id);
    PP.renderProfiles();
  });
  const deselect = () => { selected.clear(); PP.renderProfiles(); $('select-all').focus(); };
  $('bulk-none').addEventListener('click', deselect);

  const each = (action) => PP.attempt(async () => { for (const id of [...selected]) await action(id); }, error);
  $('bulk-pause').addEventListener('click', () => {
    const paused = ![...selected].every((id) => profileOf(id).paused);
    each((id) => PP.api.updateProfile(id, { paused }));
  });
  $('bulk-clear').addEventListener('click', () => clearData([...selected]));
  $('bulk-delete').addEventListener('click', () => removeProfiles([...selected]));

  const subject = (list) => (list.length === 1 ? nameOf(list[0]) : PP.profiles(list.length));
  const openAmong = (list) => list.filter((id) => PP.state.browsers[id]).length;

  async function clearData(list) {
    const open = openAmong(list);
    const yes = await PP.confirm(`Clear the data of ${subject(list)}?`,
      `This signs ${list.length === 1 ? 'it' : 'them'} out everywhere and removes cookies and saved site data.${
        open ? ` ${open === 1 ? (list.length === 1 ? 'It is' : '1 is') : `${open} are`} open and will close first.` : ''}`, 'Clear data');
    if (yes && await working('Clearing', list, () => PP.api.clearProfileData(list))) PP.say('Data cleared');
  }
  async function removeProfiles(list) {
    const open = openAmong(list);
    const yes = await PP.confirm(`Delete ${subject(list)}?`,
      `${list.length === 1 ? 'Its' : 'Their'} logins and site data go too. This cannot be undone.${
        open ? ` ${open === 1 ? (list.length === 1 ? 'It is' : '1 is') : `${open} are`} open and will close.` : ''}`, 'Delete');
    if (yes && await working('Deleting', list, () => PP.api.removeProfiles(list))) PP.say(list.length === 1 ? 'Profile deleted' : `${list.length} profiles deleted`);
  }

  async function working(verb, list, action) {
    busy = { verb, ids: new Set(list) };
    PP.renderProfiles();
    try {
      return await PP.attempt(action, error);
    } finally {
      busy = null;
      PP.renderProfiles();
    }
  }

  $('add-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('add-count');
    const n = input.valueAsNumber;
    const room = PP.MAX - PP.state.profiles.length;
    if (!Number.isInteger(n) || n < 1 || n > room) {
      PP.showError(error, room === 1 ? 'There is room for 1 more profile.' : `Type a number from 1 to ${room}.`);
      return input.focus();
    }
    if (!await PP.attempt(() => PP.api.createProfiles(n), error)) return;
    PP.state = await PP.api.getState();
    PP.render();
    list.lastElementChild?.scrollIntoView({ block: 'nearest' });
    PP.say(`${PP.profiles(n)} added`);
  });

  /* ---- Colours ---- */

  const colors = $('colors');
  let colorRow = null;
  for (const [hex, label] of PP.COLORS) {
    const choice = el('button', { type: 'button', className: 'swatch', title: label, 'aria-label': label });
    choice.style.setProperty('--c', hex);
    choice.value = hex;
    choice.addEventListener('click', async () => {
      const row = colorRow;
      colors.hidePopover();
      const targets = selected.has(row.id) ? [...selected] : [row.id];
      await PP.attempt(async () => { for (const id of targets) await PP.api.updateProfile(id, { color: hex }); }, row.problem);
    });
    colors.append(choice);
  }
  colors.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const all = [...colors.children];
    all[(all.indexOf(document.activeElement) + step + all.length) % all.length].focus();
  });
  function openColors(row) {
    colorRow = row;
    const now = profileOf(row.id).color;
    for (const choice of colors.children) attr(choice, 'aria-pressed', choice.value === now ? 'true' : 'false');
    colors.showPopover({ source: row.swatch });
    (colors.querySelector('[aria-pressed="true"]') ?? colors.firstElementChild).focus();
  }

  /* ---- Order ---- */

  let commitTimer = 0;
  function place(id, index) {
    const next = ids().filter((each) => each !== id);
    index = Math.max(0, Math.min(next.length, index));
    if (ids()[index] === id) return false;
    next.splice(index, 0, id);
    order = next;
    PP.renderProfiles();
    PP.say(`${nameOf(id)}, ${index + 1} of ${next.length}`);
    clearTimeout(commitTimer);
    commitTimer = setTimeout(commit, 250);
    return true;
  }
  async function commit() {
    const sent = order;
    if (!sent) return;
    await PP.attempt(() => PP.api.reorderProfiles(sent), error);
    if (order === sent) {
      order = null;
      PP.state = await PP.api.getState().catch(() => PP.state);
      PP.render();
    }
  }
  function moveBy(id, by) {
    const at = ids().indexOf(id);
    place(id, by === -Infinity ? 0 : by === Infinity ? ids().length : at + by);
    rows.get(id).node.scrollIntoView({ block: 'nearest' });
  }

  let drag = null;
  function startDrag(e, row) {
    if (e.button !== 0 || drag) return;
    e.preventDefault();
    row.handle.focus();
    row.handle.setPointerCapture(e.pointerId);
    drag = { row, pointer: e.pointerId, y: e.clientY, index: null, frame: 0 };
    document.documentElement.classList.add('dragging');
    row.node.classList.add('lifted');
    const move = (ev) => { if (ev.pointerId === drag?.pointer) { drag.y = ev.clientY; aim(); } };
    const end = (ev) => {
      if (ev.type !== 'keydown' && ev.pointerId !== drag?.pointer) return;
      if (ev.type === 'keydown' && ev.key !== 'Escape') return;
      if (ev.type === 'keydown') ev.stopPropagation();
      const { index } = drag;
      cancelAnimationFrame(drag.frame);
      row.handle.removeEventListener('pointermove', move);
      for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) row.handle.removeEventListener(type, end);
      window.removeEventListener('keydown', end, true);
      document.documentElement.classList.remove('dragging');
      row.node.classList.remove('lifted');
      attr(list, 'data-drop', null);
      drag = null;
      if (ev.type === 'pointerup' && index !== null) place(row.id, index);
    };
    row.handle.addEventListener('pointermove', move);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) row.handle.addEventListener(type, end);
    window.addEventListener('keydown', end, true);
    drag.frame = requestAnimationFrame(autoScroll);
  }

  /* Where the row would land: before the first row whose middle is below the pointer. */
  function aim() {
    const box = list.getBoundingClientRect();
    const y = drag.y - box.top;
    const others = [...list.children].filter((node) => node !== drag.row.node);
    let index = others.findIndex((node) => node.offsetTop + node.offsetHeight / 2 > y);
    if (index < 0) index = others.length;
    const before = others[index];
    const lineAt = before ? before.offsetTop : (others.at(-1)?.offsetTop ?? 0) + (others.at(-1)?.offsetHeight ?? 0);
    const unchanged = ids().indexOf(drag.row.id) === index;
    drag.index = unchanged ? null : index;
    attr(list, 'data-drop', unchanged ? null : '');
    list.style.setProperty('--drop-y', `${lineAt}px`);
  }
  function autoScroll() {
    if (!drag) return;
    const box = scroller.getBoundingClientRect();
    const edge = 44;
    const speed = drag.y < box.top + edge ? drag.y - (box.top + edge) : drag.y > box.bottom - edge ? drag.y - (box.bottom - edge) : 0;
    if (speed) {
      scroller.scrollTop += Math.max(-18, Math.min(18, speed / 2));
      aim();
    }
    drag.frame = requestAnimationFrame(autoScroll);
  }

  /* ---- Keys for the whole view ---- */

  view.addEventListener('keydown', (e) => {
    const typing = e.target.matches('input[type="text"], input[type="number"]');
    if (e.key === 'a' && (e.ctrlKey || e.metaKey) && !typing) {
      e.preventDefault();
      for (const id of ids()) selected.add(id);
      PP.renderProfiles();
    }
    if (e.key === 'Delete' && !typing && selected.size) removeProfiles([...selected]);
    if (e.key === 'Escape' && selected.size && !typing) { e.stopPropagation(); deselect(); }
  });
})();

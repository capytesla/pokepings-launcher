'use strict';
/* The launch panel and the settings that take its place. The launch button below both is always there. */
(() => {
  const { $, el, text, attr, show } = PP;

  // What the controls show. It runs ahead of the saved settings while the user is changing something.
  const draft = PP.draft = { url: '', count: 5, layout: 'tabs', displayId: null, delayMs: 300 };
  const dirty = new Set();
  const seen = {};

  const link = $('link');
  const count = $('count');
  const slider = $('count-slider');
  const delay = $('delay');
  const button = $('launch');
  const display = $('display');

  /* ---- Keeping the draft and the saved settings together ---- */

  function adopt(settings) {
    for (const key of Object.keys(draft)) {
      if (Object.is(seen[key], settings[key])) continue;
      seen[key] = settings[key];
      if (dirty.has(key)) continue;
      draft[key] = settings[key];
      if (key === 'url' && document.activeElement !== link) link.value = draft.url;
    }
  }

  let saveTimer = 0;
  function edit(key, value, errorNode) {
    draft[key] = value;
    dirty.add(key);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => save(errorNode), 300);
    PP.render();
  }
  async function save(errorNode) {
    const keys = [...dirty].filter((key) => key !== 'url');
    if (!keys.length) return;
    const sent = Object.fromEntries(keys.map((key) => [key, draft[key]]));
    const ok = await PP.attempt(() => PP.api.saveSettings(sent), errorNode);
    for (const key of keys) {
      if (!ok) draft[key] = PP.state.settings[key];
      if (!ok || draft[key] === sent[key]) dirty.delete(key);
    }
    PP.render();
  }

  /** Saves the typed link, which also checks it. Returns the stored link, or null with the reason under the field. */
  PP.checkLink = async () => {
    const typed = link.value;
    const stored = await PP.attempt(async () => (await PP.api.saveSettings({ url: typed }))?.url
      ?? (await PP.api.getState()).settings.url, $('link-error'));
    attr(link, 'aria-invalid', stored ? null : 'true');
    if (!stored) return null;
    if (link.value === typed) {
      dirty.delete('url');
      draft.url = seen.url = stored;
      if (document.activeElement !== link) link.value = stored;
    }
    return stored;
  };

  /* ---- Link and saved links ---- */

  link.addEventListener('input', () => {
    draft.url = link.value;
    dirty.add('url');
    PP.showError($('link-error'), null);
    attr(link, 'aria-invalid', null);
    PP.render();
  });
  link.addEventListener('change', () => { if (link.value.trim()) PP.checkLink(); });
  link.addEventListener('focus', () => link.select());

  let linksSeen = null;
  function renderLinks(links) {
    const list = $('links');
    const signature = JSON.stringify(links);
    if (signature !== linksSeen) {
      linksSeen = signature;
      list.replaceChildren(...links.map((saved) => {
        const pick = el('button', { type: 'button', className: 'link-pick' },
          el('span', { className: 'link-label' }, saved.label), el('span', { className: 'link-host' }, PP.host(saved.url)));
        pick.title = saved.url;
        pick.addEventListener('click', () => {
          link.value = saved.url;
          link.dispatchEvent(new Event('input'));
          PP.checkLink();
        });
        const remove = PP.iconButton('close', `Remove ${saved.label}`);
        remove.addEventListener('click', async () => {
          const next = remove.closest('li').nextElementSibling ?? remove.closest('li').previousElementSibling;
          if (await PP.attempt(() => PP.api.removeLink(saved.id), $('link-error'))) {
            (next?.querySelector('.link-pick') ?? link).focus();
          }
        });
        const item = el('li', {}, pick, remove);
        item.url = saved.url;
        return item;
      }));
    }
    let known = false;
    for (const item of list.children) {
      const same = PP.sameLink(item.url, draft.url);
      known ||= same;
      attr(item.firstElementChild, 'aria-pressed', same ? 'true' : 'false');
    }
    show(list, links.length > 0);
    show($('link-save'), draft.url.trim() && !known && $('name-link').hidden);
  }

  const naming = $('name-link');
  const nameInput = $('name-link-input');
  $('link-save').addEventListener('click', async () => {
    if (!await PP.checkLink()) return link.focus();
    show(naming, true);
    nameInput.value = PP.host(draft.url);
    PP.render();
    nameInput.select();
  });
  async function saveLink() {
    const added = await PP.attempt(() => PP.api.addLink({ label: nameInput.value, url: draft.url }), $('link-error'));
    if (!added) return nameInput.focus();
    stopNaming();
  }
  function stopNaming() {
    const hadFocus = naming.contains(document.activeElement);
    show(naming, false);
    PP.render();
    if (hadFocus) link.focus();
  }
  $('name-link-save').addEventListener('click', saveLink);
  nameInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); saveLink(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); stopNaming(); }
  });

  /* ---- Count ---- */

  let most = PP.MAX;
  const within = (n) => Math.max(1, Math.min(most, n));

  function setCount(value, from) {
    PP.showError($('count-error'), null);
    edit('count', within(value), $('count-error'));
    if (from !== count) count.value = draft.count;
  }
  slider.addEventListener('input', () => setCount(slider.valueAsNumber, slider));
  count.addEventListener('input', () => {
    const typed = count.valueAsNumber;
    if (!Number.isInteger(typed)) return; // empty or half typed: keep the last good number
    if (typed < 1 || typed > most) {
      PP.showError($('count-error'), most < PP.MAX
        ? `Up to ${most} can open, because ${PP.MAX - most} of your ${PP.MAX} profiles are paused.`
        : `Choose between 1 and ${PP.MAX} browsers.`);
      edit('count', within(typed), $('count-error'));
      return;
    }
    setCount(typed, count);
  });
  count.addEventListener('blur', () => { count.value = draft.count; PP.showError($('count-error'), null); });
  count.addEventListener('focus', () => count.select());
  count.addEventListener('keydown', (e) => {
    const step = { PageUp: 10, PageDown: -10 }[e.key];
    if (step) { e.preventDefault(); setCount(draft.count + step); }
  });
  $('count-less').addEventListener('click', () => setCount(draft.count - 1));
  $('count-more').addEventListener('click', () => setCount(draft.count + 1));

  function fill(range) {
    const share = (range.valueAsNumber - range.min) / (range.max - range.min || 1);
    range.style.setProperty('--fill', `${(share * 100).toFixed(2)}%`);
  }

  function renderCount(state) {
    const paused = state.profiles.filter((p) => p.paused).length;
    most = Math.max(1, PP.MAX - paused);
    // Paused profiles can leave fewer than the saved number: show what will really open.
    if (draft.count > most) draft.count = most;
    attr(slider, 'max', most);
    attr(count, 'max', most);
    if (slider.valueAsNumber !== draft.count) slider.value = draft.count;
    if (document.activeElement !== count && count.valueAsNumber !== draft.count) count.value = draft.count;
    fill(slider);
    $('count-less').disabled = draft.count <= 1;
    $('count-more').disabled = draft.count >= most;
  }

  /* ---- Layout diagrams: the real arrangement of this many windows on the chosen monitor ---- */

  for (const radio of document.querySelectorAll('input[name="layout"]')) {
    radio.addEventListener('change', () => edit('layout', radio.value, $('launch-error')));
  }

  // Follows src/main/layout.js. Sizes are in screen pixels and scaled down by the viewBox.
  const MIN_W = 480;
  const MIN_H = 360;
  function spans(parts, length, minimum) {
    const size = Math.min(minimum, length);
    if (length / parts >= size) return Array.from({ length: parts }, (_, i) => [(length * i) / parts, length / parts]);
    return Array.from({ length: parts }, (_, i) => [((length - size) * i) / (parts - 1), size]);
  }
  function gridPlan(n, area) {
    let best = null;
    for (let columns = 1; columns <= n; columns++) {
      const rows = Math.ceil(n / columns);
      const inLastRow = n - columns * (rows - 1);
      const width = area.width / columns;
      const height = area.height / rows;
      const misfit = (w) => Math.abs(Math.log(w / height / 1.4));
      const shape = (misfit(width) * (n - inLastRow) + misfit(area.width / inLastRow) * inLastRow) / n;
      const fits = width >= MIN_W && height >= MIN_H;
      if (!best || (fits && !best.fits) || (fits === best.fits && shape < best.shape)) best = { columns, rows, inLastRow, fits, shape };
    }
    const vertical = spans(best.rows, area.height, MIN_H);
    const full = spans(best.columns, area.width, MIN_W);
    const last = spans(best.inLastRow, area.width, MIN_W);
    return Array.from({ length: n }, (_, i) => {
      const row = Math.floor(i / best.columns);
      const [x, width] = (row === best.rows - 1 ? last : full)[i % best.columns];
      const [y, height] = vertical[row];
      return { x, y, width, height };
    });
  }
  // Real steps are a tab strip high, far too small to see at this size, so the picture steps wider
  // and shows as many windows as then fit: enough to read "stepped", and one or two runs like the real thing.
  function cascadePlan(n, area) {
    const width = Math.min(area.width * 0.65, area.height * 0.65 * 1.6);
    const height = Math.min(area.height * 0.65, width * 1.2);
    const step = area.width * 0.055;
    const perRun = Math.min(n, Math.floor((area.height - height) / step) + 1);
    const runs = Math.min(Math.ceil(n / perRun), 2);
    const shown = Math.min(n, perRun * runs);
    return Array.from({ length: shown }, (_, i) => ({ x: ((i % perRun) + Math.floor(i / perRun) * 1.6) * step, y: (i % perRun) * step, width, height }));
  }
  const PLANS = {
    stack: (n, area) => [{ x: 0, y: 0, ...area }],
    grid: gridPlan,
    cascade: cascadePlan,
    tabs: (n, area) => [{ x: 0, y: 0, ...area }],
  };

  let plansSeen = '';
  function renderLayouts(state) {
    const chosen = state.displays.find((d) => d.id === draft.displayId) ?? state.displays.find((d) => d.primary) ?? state.displays[0];
    const area = { width: chosen?.width || 1920, height: chosen?.height || 1080 };
    const signature = [draft.count, area.width, area.height].join();
    for (const radio of document.querySelectorAll('input[name="layout"]')) {
      if (radio.checked !== (radio.value === draft.layout)) radio.checked = radio.value === draft.layout;
      if (signature === plansSeen) continue;
      const svg = radio.nextElementSibling;
      // Scale: the monitor is 100 units wide, so line widths look the same on every screen shape.
      const k = 100 / area.width;
      const high = area.height * k;
      attr(svg, 'viewBox', `-2 -2 104 ${high + 4}`);
      const windows = PLANS[radio.value](draft.count, area);
      const parts = [PP.svg('rect', { class: 'plan-screen', x: -1, y: -1, width: 102, height: high + 2, rx: 4 })];
      if (radio.value === 'tabs') {
        // One window; its tab row holds a browser per tab, so the picture shows the tabs, as many as fit.
        parts.push(PP.svg('rect', { class: 'plan-window', x: 0, y: 0, width: 100, height: high, rx: 3 }));
        const shown = Math.min(draft.count, 8);
        const width = Math.min(22, 92 / shown);
        for (let i = 0; i < shown; i++) {
          parts.push(PP.svg('rect', { class: 'plan-under', x: (4 + i * width).toFixed(2), y: 4, width: (width - 2).toFixed(2), height: 7, rx: 1.5 }));
        }
      } else if (radio.value === 'stack' && draft.count > 1) {
        // All of them are full screen; the edges above hint at the ones underneath.
        parts.push(PP.svg('path', { class: 'plan-under', d: `M9 4.5h82M5 9h90` }));
        parts.push(PP.svg('rect', { class: 'plan-window', x: 0, y: 13, width: 100, height: high - 13, rx: 3 }));
      } else {
        for (const w of windows) {
          parts.push(PP.svg('rect', {
            class: 'plan-window', x: (w.x * k).toFixed(2), y: (w.y * k).toFixed(2),
            width: (w.width * k).toFixed(2), height: (w.height * k).toFixed(2), rx: windows.length > 30 ? 1 : 3,
          }));
        }
      }
      svg.replaceChildren(...parts);
    }
    plansSeen = signature;
    text($('all-arrange').lastElementChild, 'Arrange');
    attr($('all-arrange'), 'title', `${draft.layout === 'tabs' ? 'Put every open browser full screen' : `Arrange every open browser as a ${draft.layout}`}${state.displays.length > 1 && chosen ? ` on ${chosen.label}` : ''}`);
  }

  /* ---- Monitor ---- */

  display.addEventListener('change', () => {
    const picked = PP.state.displays.find((d) => String(d.id) === display.value);
    edit('displayId', !picked || picked.primary ? null : picked.id, $('launch-error'));
  });
  let displaysSeen = '';
  function renderDisplays(state) {
    show($('display-block'), state.displays.length > 1);
    const signature = JSON.stringify(state.displays);
    if (signature !== displaysSeen) {
      displaysSeen = signature;
      display.replaceChildren(...state.displays.map((d) =>
        el('option', { value: String(d.id) }, `${d.label}${d.primary ? ' (main)' : ''}, ${d.width} × ${d.height}`)));
    }
    const wanted = state.displays.find((d) => d.id === draft.displayId) ?? state.displays.find((d) => d.primary);
    if (wanted && document.activeElement !== display && display.value !== String(wanted.id)) display.value = String(wanted.id);
  }

  /* ---- Launch button ---- */

  let starting = false;
  let startedAt = 0;
  let wasActive = false;
  const running = () => starting || PP.state.launch.active;

  const gb = (mb) => {
    const value = mb / 1024;
    return `${value >= 10 ? Math.round(value) : Math.round(value * 10) / 10} GB`;
  };

  function renderLaunch(state) {
    const plan = PP.plan(state, draft.count);
    const { launch, memory } = state;
    const active = running();
    let label;
    let note = '';
    let also = '';
    let warn = false;
    let blocked = false;

    if (active) {
      label = 'Cancel';
      note = 'Cancelling keeps the ones that are open already';
    } else if (plan.opens === 0) {
      blocked = true;
      const paused = state.profiles.length && state.profiles.every((p) => p.paused);
      label = paused ? 'Every profile is paused' : draft.count === 1 ? 'It is open already' : `All ${draft.count} are open`;
      note = paused ? 'Resume one in Profiles to launch' : 'Choose a higher number to open more';
    } else {
      label = `Open ${plan.opens}${plan.already ? ' more' : ''} ${plan.opens === 1 ? 'browser' : 'browsers'}`;
      const need = plan.opens * memory.perBrowserMB;
      warn = need > memory.freeMB;
      note = warn
        ? `Needs about ${gb(need)} of memory, only ${gb(memory.freeMB)} is free`
        : `About ${gb(need)} of memory, ${gb(memory.freeMB)} is free`;
      if (plan.already) also = `The ${plan.already} already open ${plan.already === 1 ? 'loads' : 'load'} the link again`;
    }
    text($('launch-label'), label);
    text($('launch-progress'), active && launch.total ? `${launch.done} of ${launch.total}` : '');
    text($('note'), note);
    text($('note-also'), also);
    attr($('note'), 'data-warn', warn ? '' : null);
    attr(button, 'data-state', active ? 'running' : 'ready');
    attr(button, 'aria-disabled', blocked ? 'true' : null);
    $('launch-fill').style.setProperty('--done', active && launch.total ? launch.done / launch.total : 0);

    if (launch.active) PP.followLaunch();
    if (wasActive && !launch.active) {
      const opened = launch.done;
      PP.say(launch.failed ? `${PP.browsers(launch.failed)} did not open` : `${PP.browsers(opened)} ready`);
      if (launch.failed) {
        PP.showError($('launch-error'), `${launch.failed === 1 ? '1 browser' : `${launch.failed} browsers`} did not open. Launch again to retry.`);
      }
    }
    wasActive = launch.active;
  }

  /** Starts a launch. Never cancels, so Enter and Ctrl+Enter are safe to press twice. */
  PP.launch = async () => {
    if (running() || button.getAttribute('aria-disabled')) return;
    PP.showError($('launch-error'), null);
    const url = await PP.checkLink();
    if (!url) {
      if (!$('settings').hidden) PP.closeSettings();
      return link.focus();
    }
    clearTimeout(saveTimer);
    for (const key of ['count', 'layout', 'displayId']) dirty.delete(key);
    starting = true;
    startedAt = Date.now();
    PP.render();
    PP.say(`Opening ${PP.browsers(PP.plan(PP.state, draft.count).opens)}`);
    await PP.attempt(() => PP.api.launch({ url, count: draft.count, layout: draft.layout, displayId: draft.displayId }), $('launch-error'));
    starting = false;
    PP.render();
  };

  button.addEventListener('click', () => {
    if (!running()) return PP.launch();
    // A double click on the launch button must not land on Cancel.
    if (Date.now() - startedAt < 600) return;
    PP.attempt(() => PP.api.cancelLaunch(), $('launch-error'));
  });
  $('launch-form').addEventListener('submit', (e) => e.preventDefault());
  for (const field of [link, count]) {
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.isComposing) { e.preventDefault(); PP.launch(); }
    });
  }

  /* ---- Settings ---- */

  delay.addEventListener('input', () => edit('delayMs', delay.valueAsNumber, $('settings-error')));
  const toggles = { 'set-restore': 'restoreOnStart', 'set-confirm': 'confirmCloseAll', 'set-update': 'autoUpdate', 'set-search': 'search' };
  for (const [id, key] of Object.entries(toggles)) {
    const control = $(id);
    control.addEventListener('change', async () => {
      const value = control.type === 'checkbox' ? control.checked : control.value;
      await PP.attempt(() => PP.api.saveSettings({ [key]: value }), $('settings-error'));
      control.pending = false;
      PP.render();
    });
    control.addEventListener('input', () => { control.pending = true; });
  }

  function renderSettings(state) {
    if (delay.valueAsNumber !== draft.delayMs) delay.value = draft.delayMs;
    fill(delay);
    text($('delay-out'), draft.delayMs ? `${(draft.delayMs / 1000).toFixed(1)} s` : 'None');
    for (const [id, key] of Object.entries(toggles)) {
      const control = $(id);
      if (control.pending) continue;
      if (control.type === 'checkbox') { if (control.checked !== state.settings[key]) control.checked = state.settings[key]; }
      else if (document.activeElement !== control && control.value !== state.settings[key]) control.value = state.settings[key];
    }
    const u = state.update ?? {};
    const status = {
      checking: 'checking for updates…',
      downloading: `downloading ${u.version ?? 'the update'}${u.percent ? ` (${u.percent}%)` : ''}`,
      ready: `${u.version} is ready, restart to update`,
      available: `${u.version} is out`,
      error: 'the last update check failed',
      idle: u.checkedAt ? 'up to date' : '',
    }[u.status] ?? '';
    text($('version'), `PokePings Launcher ${state.version}${status ? `, ${status}` : ''}`);
    show($('check-update'), Boolean(u.supported));
    $('check-update').disabled = ['checking', 'downloading'].includes(u.status);
  }

  async function setup(action, done) {
    show($('setup-note'), false);
    const result = await PP.attempt(action, $('setup-error'));
    if (!result || result.cancelled) return;
    text($('setup-note'), done);
    show($('setup-note'), true);
  }
  $('set-export').addEventListener('click', () => setup(() => PP.api.exportSetup(), 'Setup exported'));
  $('set-import').addEventListener('click', () => setup(() => PP.api.importSetup(), 'Setup imported'));
  $('check-update').addEventListener('click', () => PP.attempt(() => PP.api.checkUpdates(), $('about-error')));
  $('open-data').addEventListener('click', () => PP.attempt(() => PP.api.openDataFolder(), $('about-error')));
  $('open-site').addEventListener('click', () => PP.attempt(() => PP.api.openExternal('website'), $('about-error')));
  $('open-source').addEventListener('click', () => PP.attempt(() => PP.api.openExternal('source'), $('about-error')));

  PP.renderPanel = () => {
    const { state } = PP;
    adopt(state.settings);
    renderCount(state);
    renderLinks(state.links);
    renderLayouts(state);
    renderDisplays(state);
    renderLaunch(state);
    renderSettings(state);
  };
})();

'use strict';
/* Start-up, the two views, the recovery bar and the keys that work everywhere. */
(() => {
  const { $, text, attr, show } = PP;

  PP.render = () => {
    if (!PP.state) return;
    PP.renderPanel();
    PP.renderBoard();
    PP.renderProfiles();
    renderRecover();
    renderUpdate();
    PP.renderHold?.();
  PP.renderWhatsNew?.();
  };

  /* ---- Views: Profiles takes the place of the board, Settings the place of the launch controls ---- */

  function toggle(button, shown, hidden, title, open) {
    show(shown, open);
    show(hidden, !open);
    attr(button, 'aria-expanded', open ? 'true' : 'false');
    PP.render();
    (open ? title : button).focus();
  }
  const profilesOpen = () => !$('profiles').hidden;
  const settingsOpen = () => !$('settings').hidden;
  const setProfiles = (open) => toggle($('btn-profiles'), $('profiles'), $('board-view'), $('profiles-title'), open);
  const setSettings = (open) => toggle($('btn-settings'), $('settings'), $('launch-form'), $('settings-title'), open);
  PP.closeSettings = () => setSettings(false);

  $('btn-profiles').addEventListener('click', () => setProfiles(!profilesOpen()));
  $('profiles-done').addEventListener('click', () => setProfiles(false));
  $('btn-settings').addEventListener('click', () => setSettings(!settingsOpen()));
  $('settings-done').addEventListener('click', () => setSettings(false));

  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open], :popover-open')) return;
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      PP.launch();
    } else if (e.key === 'Escape' && !e.defaultPrevented) {
      if (settingsOpen()) setSettings(false);
      else if (profilesOpen()) setProfiles(false);
    }
  });

  /* ---- The session that was open when the app last stopped ---- */

  const bar = $('recover');
  const yes = $('recover-yes');
  const no = $('recover-no');
  let leaving = 0; // timer while a dismissal can still be undone
  let busy = false;

  function when(at) {
    const date = new Date(at);
    if (Number.isNaN(date.getTime())) return '';
    const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000);
    if (days === 0) return `, today at ${time}`;
    if (days === 1) return `, yesterday at ${time}`;
    return `, on ${date.toLocaleDateString([], { day: 'numeric', month: 'long' })}`;
  }

  function renderRecover() {
    const lost = PP.state.recoverable;
    show(bar, Boolean(lost));
    if (!lost) {
      clearTimeout(leaving);
      leaving = 0;
      return;
    }
    const one = lost.count === 1;
    text($('recover-text'), leaving
      ? `Dismissed. ${one ? 'It' : 'They'} can still be reopened for a moment`
      : `${PP.browsers(lost.count)} ${one ? 'was' : 'were'} open when the app closed unexpectedly${when(lost.at)}`);
    text(yes, one ? 'Reopen it' : `Reopen all ${lost.count}`);
    show(yes, !leaving);
    text(no, leaving ? 'Undo' : 'Dismiss');
    yes.disabled = no.disabled = busy;
    attr(bar, 'data-leaving', leaving ? '' : null);
  }

  async function settle(action) {
    busy = true;
    renderRecover();
    await PP.attempt(action, $('recover-error'));
    busy = false;
    renderRecover();
  }
  yes.addEventListener('click', () => settle(() => PP.api.restoreSession()));
  no.addEventListener('click', () => {
    if (leaving) {
      clearTimeout(leaving);
      leaving = 0;
    } else {
      // Dismissing throws the saved windows away for good, so it waits a few seconds for a change of mind.
      leaving = setTimeout(() => { leaving = 0; settle(() => PP.api.dismissSession()); }, 6000);
    }
    renderRecover();
    no.focus();
  });

  /* ---- Update ---- */

  const updateBar = $('update');
  let laterFor = null; // the version "Later" was pressed for; a newer one asks again
  let updating = false;

  function renderUpdate() {
    const u = PP.state.update;
    const ready = u?.status === 'ready';
    const out = u?.status === 'available';
    const shown = (ready || out) && laterFor !== u.version;
    show(updateBar, shown);
    if (!shown) return;
    text($('update-text'), ready
      ? `Version ${u.version} is ready. Restart to update; your open browsers come back by themselves.`
      : `Version ${u.version} is out.`);
    text($('update-yes'), ready ? (updating ? 'Restarting…' : 'Restart now') : 'Download');
    $('update-yes').disabled = updating;
  }

  $('update-yes').addEventListener('click', async () => {
    const u = PP.state.update;
    if (u?.status === 'ready') {
      updating = true;
      renderUpdate();
      if (!await PP.attempt(() => PP.api.installUpdate(), $('update-error'))) updating = false;
      renderUpdate();
    } else {
      PP.attempt(() => PP.api.openDownloadPage(), $('update-error'));
    }
  });
  $('update-no').addEventListener('click', () => {
    laterFor = PP.state.update?.version ?? null;
    renderUpdate();
  });

  /* ---- Start ---- */

  PP.api.onState((state) => {
    PP.state = state;
    PP.render();
  });
  PP.api.getState().then((state) => {
    PP.state ??= state;
    PP.render();
    document.documentElement.classList.add('ready');
  }, (error) => PP.showError($('board-error'), error));
})();

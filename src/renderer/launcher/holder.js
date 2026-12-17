'use strict';
/* Queue batches: open a few browsers, the person solves them and presses Done, they are held, the next few open. */
(() => {
  const { $, text, show } = PP;
  const error = $('hold-error');
  const sizeOf = () => Number(document.querySelector('input[name="hold-size"]:checked')?.value) || 4;
  let busy = false;

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  function render() {
    const { batch, browsers } = PP.state;
    const running = Boolean(batch?.active);
    const held = Object.values(browsers).filter((b) => b.status === 'held');
    const turns = held.filter((b) => b.turn).length;
    show($('hold-start'), !running);
    show($('hold-auto').closest('label'), !running);
    show($('hold-run'), running);
    if (running) {
      text($('hold-step'), `${batch.held} of ${batch.total} held`);
      const open = batch.current.length;
      text($('hold-say'), batch.unsolved
        ? `Solve the captcha in ${plural(batch.unsolved, 'window', 'windows')}.${batch.auto ? ' Each one is held by itself once it is in line.' : ' Then press Done.'}${batch.toGo ? ` ${batch.toGo} more to open.` : ''}`
        : open
          ? (batch.auto ? `${plural(open, 'window', 'windows')} on screen. Each one is held by itself once it is in line.` : `Solve all captchas in the ${plural(open, 'window', 'windows')}, then press Done.`)
          : `Opening the next ${batch.size}…`);
      $('hold-done').disabled = busy || !open;
      text($('hold-done').lastChild, batch.auto ? 'Hold all on screen now' : 'Done');
    }
    text($('hold-go'), `Start queue · ${plural(PP.draft.count, 'browser', 'browsers')}`);
    show($('hold-held'), held.length > 0);
    text($('hold-count'), `${plural(held.length, 'queue', 'queues')} held${turns ? `, ${turns} let in` : ''}`);
    $('hold-go').disabled = busy;
  }

  const wrap = (action) => async () => {
    busy = true;
    render();
    await PP.attempt(action, error);
    busy = false;
    PP.render();
  };

  $('hold-go').addEventListener('click', wrap(async () => {
    const url = await PP.checkLink();
    if (!url) return;
    const at = sizeOf();
    await PP.api.startBatch({ url, total: PP.draft.count, size: at, displayId: PP.draft.displayId ?? null, auto: $('hold-auto').checked });
  }));
  $('hold-done').addEventListener('click', wrap(() => PP.api.batchDone()));
  $('hold-stop').addEventListener('click', wrap(() => PP.api.stopBatch()));
  $('hold-cookies').addEventListener('click', async (e) => {
    const button = e.currentTarget;
    const held = Object.values(PP.state.browsers).filter((b) => b.status === 'held').length;
    if (!await PP.confirm('Clear all cookies?',
      `Every browser starts fresh in the queue and is signed out of every site.${held ? ` Your ${plural(held, 'held queue keeps', 'held queues keep')} theirs.` : ''}`,
      'Clear cookies')) return;
    button.disabled = true;
    try {
      const { cleared, skipped } = await PP.api.clearAllCookies();
      PP.say(`Cookies cleared in ${plural(cleared, 'browser', 'browsers')}${skipped ? `, ${skipped} held kept theirs` : ''}`);
      button.textContent = 'Cookies cleared';
      setTimeout(() => { button.textContent = 'Clear all cookies'; }, 2500);
    } catch (err) { error(err); } finally { button.disabled = false; }
  });
  $('hold-drop').addEventListener('click', async () => {
    const held = Object.values(PP.state.browsers).filter((b) => b.status === 'held').length;
    if (!await PP.confirm(`Drop ${plural(held, 'held queue', 'held queues')}?`,
      'Their places in the queue are lost, unless you kept the links.', 'Drop them')) return;
    PP.attempt(() => PP.api.dropAllHeld(), error);
  });

  /* ---- Let in: a chime, for when the launcher is not being looked at ---- */
  let audio = null;
  // Let in: three rising notes. Almost through: two softer, lower ones.
  function chime(near = false) {
    try {
      audio ??= new AudioContext();
      const now = audio.currentTime;
      const peak = near ? 0.14 : 0.25;
      (near ? [659, 880] : [880, 1175, 1568]).forEach((hz, i) => {
        const tone = audio.createOscillator();
        const gain = audio.createGain();
        tone.type = 'sine';
        tone.frequency.value = hz;
        gain.gain.setValueAtTime(0.0001, now + i * 0.14);
        gain.gain.exponentialRampToValueAtTime(peak, now + i * 0.14 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.14 + 0.5);
        tone.connect(gain).connect(audio.destination);
        tone.start(now + i * 0.14);
        tone.stop(now + i * 0.14 + 0.55);
      });
    } catch (error) {
      console.error('Chime failed:', error);
    }
  }
  PP.api.onTurn((id, kind) => {
    chime(kind === 'near');
    const name = PP.state?.profiles.find((p) => p.id === id)?.name ?? 'A browser';
    PP.say(kind === 'near' ? `${name} is almost through the queue` : `${name} got let in`);
  });

  // launcher.js calls this from PP.render, which it defines after this file has loaded.
  PP.renderHold = render;
})();

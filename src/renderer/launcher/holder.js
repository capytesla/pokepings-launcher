'use strict';
/* Queue batches: open a few browsers, the person solves them and presses Done, they are held, the next few open. */
(() => {
  const { $, text, show } = PP;
  const error = $('hold-error');
  const size = $('hold-size');
  let busy = false;

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  function render() {
    const { batch, browsers } = PP.state;
    const running = Boolean(batch?.active);
    const held = Object.values(browsers).filter((b) => b.status === 'held');
    const turns = held.filter((b) => b.turn).length;
    show($('hold-start'), !running);
    show($('hold-hint'), !running && !held.length);
    show($('hold-run'), running);
    if (running) {
      text($('hold-step'), `Batch ${batch.batch} of ${batch.batches}`);
      text($('hold-say'), batch.opening
        ? `Opening ${plural(batch.current.length, 'browser', 'browsers')}…`
        : batch.unsolved
          ? `${batch.unsolved} of ${batch.current.length} still ${batch.unsolved === 1 ? 'shows' : 'show'} the captcha. Done holds the solved ones and keeps the rest open.`
          : `Solve all captchas in the ${plural(batch.current.length, 'window', 'windows')}, then press Done.`);
      $('hold-done').disabled = busy || batch.opening;
      text($('hold-done').lastChild, batch.batch < batch.batches ? 'Done, open the next ones' : 'Done');
    }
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
    const at = Math.max(1, Math.min(12, Math.round(Number(size.value) || 5)));
    size.value = String(at);
    await PP.api.startBatch({ url, total: PP.draft.count, size: at, displayId: PP.draft.displayId ?? null });
  }));
  $('hold-done').addEventListener('click', wrap(() => PP.api.batchDone()));
  $('hold-stop').addEventListener('click', wrap(() => PP.api.stopBatch()));
  $('hold-drop').addEventListener('click', async () => {
    const held = Object.values(PP.state.browsers).filter((b) => b.status === 'held').length;
    if (!await PP.confirm(`Drop ${plural(held, 'held queue', 'held queues')}?`,
      'Their places in the queue are lost, unless you kept the links.', 'Drop them')) return;
    PP.attempt(() => PP.api.dropAllHeld(), error);
  });

  // launcher.js calls this from PP.render, which it defines after this file has loaded.
  PP.renderHold = render;
})();

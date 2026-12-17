'use strict';
/* What's new: after an update, the notes of the versions this person has not seen yet. Shown once. */
(() => {
  const dialog = PP.$('whats-new');
  const list = PP.$('whats-new-list');
  let shown = false;

  PP.renderWhatsNew = () => {
    const pending = PP.state?.whatsNew;
    if (!pending?.length || shown) return;
    shown = true;
    list.replaceChildren(...pending.map(({ version, notes }) => {
      const part = document.createElement('section');
      const head = document.createElement('h2');
      head.textContent = `Version ${version}`;
      const items = document.createElement('ul');
      for (const note of notes) {
        const item = document.createElement('li');
        item.textContent = note;
        items.append(item);
      }
      part.append(head, items);
      return part;
    }));
    dialog.addEventListener('close', () => { PP.api.dismissWhatsNew().catch(() => {}); }, { once: true });
    dialog.showModal();
  };
})();

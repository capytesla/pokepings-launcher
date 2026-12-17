'use strict';
// On a Mac the window buttons sit on the left, and Cmd does what Ctrl does here.
if (/^Mac/i.test(navigator.platform)) document.documentElement.classList.add('mac');
if (/^Mac/i.test(navigator.platform)) {
  // Tooltips name the Mac's keys.
  addEventListener('DOMContentLoaded', () => {
    for (const node of document.querySelectorAll('[title*="Ctrl+"]')) node.title = node.title.replaceAll('Ctrl+', '⌘');
  });
}
const PP = window.PP = { api: window.pokepings, state: null };

// Same list as PROFILE_COLORS in src/main/store.js, which refuses anything else.
PP.COLORS = [['#38bdf8', 'Sky'], ['#ff7ac6', 'Pink'], ['#a3e635', 'Lime'], ['#b57bff', 'Violet'],
  ['#ff8f3f', 'Orange'], ['#2dd4a7', 'Teal'], ['#ff5a5f', 'Red'], ['#5b7cfa', 'Blue']];
PP.MAX = 100;

PP.$ = (id) => document.getElementById(id);

PP.el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key in node && key !== 'role') node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
};

PP.svg = (tag, attrs = {}) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
  return node;
};
PP.icon = (name) => {
  const node = PP.svg('svg', { class: 'i', 'aria-hidden': 'true' });
  node.append(PP.svg('use', { href: `#i-${name}` }));
  return node;
};
PP.setIcon = (button, name) => PP.attr(button.querySelector('use'), 'href', `#i-${name}`);

PP.iconButton = (icon, label, props = {}) =>
  PP.el('button', { type: 'button', className: 'icon-btn', title: label, 'aria-label': label, ...props }, PP.icon(icon));

/* State arrives up to 20 times a second, so nothing is written to the page unless it changed. */
PP.text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
PP.attr = (node, name, value) => {
  if (value === null || value === false) { if (node.hasAttribute(name)) node.removeAttribute(name); }
  else if (node.getAttribute(name) !== String(value)) node.setAttribute(name, value);
};
PP.show = (node, visible) => { if (node.hidden === Boolean(visible)) node.hidden = !visible; };

PP.browsers = (n) => `${n} ${n === 1 ? 'browser' : 'browsers'}`;
PP.profiles = (n) => `${n} ${n === 1 ? 'profile' : 'profiles'}`;

PP.message = (error) => String(error?.message || error || 'Something went wrong. Try again.')
  .replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, '');

PP.showError = (node, error) => {
  PP.text(node, error ? PP.message(error) : '');
  PP.show(node, Boolean(error));
};

/** Runs an action and shows its failure in errorNode. Resolves to false when it failed. */
PP.attempt = async (action, errorNode) => {
  PP.showError(errorNode, null);
  try {
    return (await action()) ?? true;
  } catch (error) {
    PP.showError(errorNode, error);
    return false;
  }
};

PP.say = (text) => { PP.$('live').textContent = text; };

/** Short readable form of a link, also while it is still being typed. */
PP.host = (link) => {
  const text = (link ?? '').trim();
  if (!text) return '';
  if (/^[a-z]:[\\/]/i.test(text)) return text.split(/[\\/]/).pop();
  const url = URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  if (!url) return text;
  if (url.protocol === 'file:') return url.pathname.split('/').pop();
  return url.host.replace(/^www\./, '') || text;
};

PP.sameLink = (a, b) => {
  const full = (v) => {
    const text = (v ?? '').trim();
    return URL.parse(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`)?.href ?? text;
  };
  return full(a) === full(b);
};

PP.confirm = (title, text, yes) => new Promise((resolve) => {
  const dialog = PP.$('confirm');
  PP.text(PP.$('confirm-title'), title);
  PP.text(PP.$('confirm-text'), text);
  PP.text(PP.$('confirm-yes'), yes);
  dialog.returnValue = '';
  dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
  dialog.showModal();
});

/** What pressing launch would do for this count. The board and the launch button both read from here. */
PP.plan = (state, count) => {
  const runnable = state.profiles.filter((p) => !p.paused);
  const first = runnable.slice(0, count);
  const closed = first.filter((p) => !state.browsers[p.id]);
  const missing = Math.min(Math.max(0, count - runnable.length), Math.max(0, PP.MAX - state.profiles.length));
  return {
    next: new Set(closed.map((p) => p.id)),
    ghosts: missing,
    opens: closed.length + missing,
    already: first.length - closed.length,
  };
};

PP.openCount = (state) => Object.values(state.browsers).filter((b) => b.status === 'open' || b.status === 'crashed').length;

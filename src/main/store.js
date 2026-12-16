'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { resolveLink, isWebUrl, SEARCH_ENGINES } = require('./url');

const FILE_VERSION = 1;
const MAX_PROFILES = 100;
const MAX_LINKS = 200;
const MAX_NAME = 60;
const SAVE_DELAY = 300;
const MAX_RETRY_DELAY = 30_000;
const DAMAGED_COPIES = 3;

// Yellow (#ffc629) is reserved for the launch action, so it is not here.
const PROFILE_COLORS = Object.freeze(['#38bdf8', '#ff7ac6', '#a3e635', '#b57bff', '#ff8f3f', '#2dd4a7', '#ff5a5f', '#5b7cfa']);
const LAYOUTS = ['stack', 'grid', 'cascade', 'tabs'];
const DEFAULTS = Object.freeze({
  url: 'https://poke-pings.com', count: 5, layout: 'tabs', displayId: null, delayMs: 300,
  restoreOnStart: false, confirmCloseAll: true, search: 'duckduckgo', autoUpdate: true,
});

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/* ---- Field rules: return the value to store, or throw with a message for the user ---- */

function cleanLink(value) {
  const url = resolveLink(value);
  // Keep "https://poke-pings.com" the way it was typed instead of adding a slash.
  return url === `${value}/` ? value : url;
}

function cleanName(value, message) {
  const name = typeof value === 'string' ? value.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim() : '';
  if (!name) throw new Error(message);
  if (name.length > MAX_NAME) throw new Error(`Keep the name to ${MAX_NAME} characters or fewer.`);
  return name;
}

const wholeNumber = (min, max, message) => (v) => {
  if (!Number.isInteger(v) || v < min || v > max) throw new Error(message);
  return v;
};
const oneOf = (values, message) => (v) => {
  if (!values.includes(v)) throw new Error(message);
  return v;
};
const yesNo = (v) => {
  if (typeof v !== 'boolean') throw new Error('That setting can only be on or off.');
  return v;
};

const checkCount = wholeNumber(1, MAX_PROFILES, `Choose between 1 and ${MAX_PROFILES} browsers.`);
const SETTING_RULES = {
  url: cleanLink,
  count: checkCount,
  layout: oneOf(LAYOUTS, 'Choose stack, grid, cascade or tabs.'),
  displayId: (v) => (v === null ? null : wholeNumber(-Infinity, Infinity, 'That monitor is not available.')(v)),
  delayMs: wholeNumber(0, 5000, 'The delay must be between 0 and 5000 milliseconds.'),
  restoreOnStart: yesNo,
  confirmCloseAll: yesNo,
  autoUpdate: yesNo,
  search: oneOf(Object.keys(SEARCH_ENGINES), 'Choose DuckDuckGo, Google or Bing.'),
};
const PROFILE_RULES = {
  name: (v) => cleanName(v, 'Give the browser a name.'),
  color: oneOf(PROFILE_COLORS, 'Choose one of the listed colours.'),
  link: (v) => (v === null || (typeof v === 'string' && !v.trim()) ? null : cleanLink(v)),
  paused: yesNo,
};

function checkPatch(patch, rules) {
  if (!isObject(patch)) throw new Error('Those changes could not be read.');
  const checked = {};
  for (const [key, rule] of Object.entries(rules)) {
    if (Object.hasOwn(patch, key) && patch[key] !== undefined) checked[key] = rule(patch[key]);
  }
  return checked;
}

function checkIds(ids) {
  if (!Array.isArray(ids)) throw new Error('That selection could not be read.');
  return new Set(ids);
}

/* ---- Repair: fix single fields of data read from disk, keep everything else ---- */

// `report` is called when something the user had was unusable; a missing field is not a loss.
function repairField(value, rule, fallback, report) {
  if (value === undefined) return fallback();
  try { return rule(value); } catch { report(); return fallback(); }
}

function repairLink(value) {
  return typeof value === 'string' && isWebUrl(value) && value === value.trim() ? value : cleanLink(value);
}

function repairNumber(rule, min, max) {
  return (v) => {
    const n = typeof v === 'string' && v.trim() ? Number(v) : v;
    return rule(Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : n);
  };
}

const SETTING_REPAIRS = {
  ...SETTING_RULES,
  url: repairLink,
  count: repairNumber(checkCount, 1, MAX_PROFILES),
  delayMs: repairNumber(SETTING_RULES.delayMs, 0, 5000),
};

function repairSettings(raw, fallback, report) {
  const settings = { ...raw };
  for (const [key, rule] of Object.entries(SETTING_REPAIRS)) {
    settings[key] = repairField(raw[key], rule, () => fallback[key], report);
  }
  return settings;
}

const cutName = (v) => cleanName(typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME) : v, 'empty');
const repairColor = (v) => PROFILE_RULES.color(typeof v === 'string' ? v.toLowerCase() : v);

function newId(taken) {
  for (;;) {
    const id = Array.from(crypto.randomBytes(12), (b) => (b % 36).toString(36)).join('');
    if (!taken.has(id)) return id;
  }
}

// The id names the folder holding a browser's logins, so a usable one is never replaced.
function repairId(value, taken, report) {
  const usable = typeof value === 'string' && /^[a-z0-9]{8,64}$/.test(value) && !taken.has(value);
  if (!usable && value !== undefined) report();
  const id = usable ? value : newId(taken);
  taken.add(id);
  return id;
}

function linkLabel(url) {
  const { hostname, pathname } = new URL(url);
  let file = pathname.split('/').pop();
  try { file = decodeURIComponent(file); } catch { /* stray % in the name */ }
  return (hostname || file || url).replace(/^www\./, '').slice(0, MAX_NAME);
}

function repairLinks(raw, report) {
  const taken = new Set();
  const links = [];
  for (const item of raw) {
    let url;
    try { url = repairLink(item.url); } catch { report(); continue; }
    links.push({ ...item, id: repairId(item.id, taken, report), label: repairField(item.label, cutName, () => linkLabel(url), report), url });
  }
  return links;
}

function lowestName(profiles) {
  const used = new Set(profiles.map((p) => p.name?.toLowerCase()));
  let n = 1;
  while (used.has(`browser ${n}`)) n++;
  return `Browser ${n}`;
}

function rarestColor(profiles) {
  const uses = (color) => profiles.filter((p) => p.color === color).length;
  return PROFILE_COLORS.reduce((best, color) => (uses(color) < uses(best) ? color : best));
}

function repairTime(value) {
  const time = typeof value === 'string' ? Date.parse(value) : value;
  if (!Number.isFinite(time) || time < 0) throw new Error('bad time');
  return time;
}

function repairProfiles(raw, report) {
  const taken = new Set();
  const profiles = [];
  for (const item of raw) {
    if (!isObject(item)) { report(); continue; }
    profiles.push({
      ...item,
      id: repairId(item.id, taken, report),
      name: repairField(item.name, cutName, () => null, report),
      color: repairField(item.color, repairColor, () => null, report),
      link: repairField(item.link, (v) => (v === null || v === '' ? null : repairLink(v)), () => null, report),
      paused: repairField(item.paused, yesNo, () => false, report),
      createdAt: repairField(item.createdAt, repairTime, () => Date.now(), report),
      lastOpenedAt: repairField(item.lastOpenedAt, (v) => (v === null ? null : repairTime(v)), () => null, report),
    });
  }
  // Filled in last so they avoid the names and colours of the profiles further down.
  for (const p of profiles) {
    p.name ??= lowestName(profiles);
    p.color ??= rarestColor(profiles);
  }
  return profiles;
}

const SECTIONS = {
  settings: { valid: isObject, repair: (raw, report) => repairSettings(raw, DEFAULTS, report) },
  links: { valid: Array.isArray, repair: repairLinks },
  profiles: { valid: Array.isArray, repair: repairProfiles },
};

function defaultData() {
  return {
    version: FILE_VERSION,
    settings: { ...DEFAULTS },
    links: [{ id: newId(new Set()), label: 'PokePings', url: DEFAULTS.url }],
    profiles: [],
  };
}

/* ---- Files ---- */

const LOCKED = new Set(['EPERM', 'EACCES', 'EBUSY']);

// Antivirus and backup tools hold a file for a moment after it changes.
function withRetry(action, attempts) {
  for (let i = 1; ; i++) {
    try { return action(); } catch (e) {
      if (!LOCKED.has(e.code) || i >= attempts) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(100, 10 * 2 ** (i - 1)));
    }
  }
}

function decode(buffer) {
  const utf16 = buffer[0] === 0xff && buffer[1] === 0xfe;
  return buffer.toString(utf16 ? 'utf16le' : 'utf8').replace(/^﻿/, '');
}

function writeWhole(file, text) {
  const fd = fs.openSync(file, 'w');
  try {
    fs.writeFileSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

class Store extends EventEmitter {
  #dir; #file; #backup; #tmp;
  #data = null;
  #dirty = false;
  #timer = null;
  #failures = 0;
  #goodText = null;      // what launcher.json holds, when it is fit to become the backup
  #rescueFirst = false;  // launcher.json holds something we could not fully use: copy it before replacing it

  constructor(dir) {
    super();
    this.#dir = dir;
    this.#file = path.join(dir, 'launcher.json');
    this.#backup = path.join(dir, 'launcher.bak.json');
    this.#tmp = path.join(dir, 'launcher.json.tmp');
  }

  load() {
    if (this.#dirty) this.flush();
    clearTimeout(this.#timer);
    this.#timer = null;

    const main = this.#read(this.#file);
    const unsaved = this.#read(this.#tmp);
    const backup = this.#read(this.#backup);
    // A complete temp file newer than the main one is a save whose final rename was blocked.
    const sources = [main, backup].filter((s) => s.data);
    if (unsaved.data && unsaved.time >= (main.time ?? 0)) sources.unshift(unsaved);

    const first = sources[0];
    let lost = false;
    const report = () => { lost = true; };
    const data = { ...defaultData(), ...first?.data };
    for (const [name, { valid, repair }] of Object.entries(SECTIONS)) {
      if (first?.data[name] !== undefined && !valid(first.data[name])) report();
      const source = sources.find((s) => valid(s.data[name]));
      if (source) data[name] = repair(source.data[name], report);
      else data[name] = defaultData()[name];
    }
    data.version = Number.isFinite(data.version) ? Math.max(data.version, FILE_VERSION) : FILE_VERSION;
    this.#data = data;

    const mainIsUsed = first !== undefined && first === main;
    this.#goodText = main.data && !(mainIsUsed && lost) ? main.text : null;
    this.#rescueFirst = main.exists && (!main.data || (mainIsUsed && lost));
    // A first run saves its defaults, so the data folder exists from the start.
    this.#dirty = lost || !mainIsUsed;
    if (this.#dirty) this.#schedule(SAVE_DELAY);
    return this;
  }

  get settings() { return structuredClone(this.#current.settings); }
  get links() { return structuredClone(this.#current.links); }
  get profiles() { return structuredClone(this.#current.profiles); }

  updateSettings(patch) {
    const checked = checkPatch(patch, SETTING_RULES);
    this.#commit({ settings: { ...this.#current.settings, ...checked } });
    return this.settings;
  }

  addLink({ label, url } = {}) {
    const { links } = this.#current;
    const cleanUrl = cleanLink(url);
    const hasLabel = label !== undefined && label !== null && String(label).trim() !== '';
    const cleanLabel = hasLabel ? cleanName(label, 'Give the link a name.') : linkLabel(cleanUrl);
    if (links.length >= MAX_LINKS) throw new Error(`You can save up to ${MAX_LINKS} links.`);
    const link = { id: newId(new Set(links.map((l) => l.id))), label: cleanLabel, url: cleanUrl };
    this.#commit({ links: [...links, link] });
    return { ...link };
  }

  removeLink(id) {
    const links = this.#current.links.filter((l) => l.id !== id);
    if (links.length !== this.#current.links.length) this.#commit({ links });
  }

  createProfiles(n) {
    checkCount(n);
    const profiles = [...this.#current.profiles];
    if (profiles.length + n > MAX_PROFILES) {
      throw new Error(`You can have up to ${MAX_PROFILES} browsers, and you already have ${profiles.length}.`);
    }
    const created = [];
    for (let i = 0; i < n; i++) {
      const profile = this.#newProfile(profiles);
      profiles.push(profile);
      created.push(profile);
    }
    this.#commit({ profiles });
    return structuredClone(created);
  }

  updateProfile(id, patch) {
    const index = this.#current.profiles.findIndex((p) => p.id === id);
    if (index < 0) throw new Error('That browser no longer exists.');
    const profile = { ...this.#current.profiles[index], ...checkPatch(patch, PROFILE_RULES) };
    this.#commit({ profiles: this.#current.profiles.with(index, profile) });
    return structuredClone(profile);
  }

  removeProfiles(ids) {
    const gone = checkIds(ids);
    const profiles = this.#current.profiles.filter((p) => !gone.has(p.id));
    if (profiles.length !== this.#current.profiles.length) this.#commit({ profiles });
  }

  // The listed profiles swap places among themselves; any the caller did not know about stay put.
  reorderProfiles(ids) {
    const { profiles } = this.#current;
    const byId = new Map(profiles.map((p) => [p.id, p]));
    const order = [...checkIds(ids)].filter((id) => byId.has(id));
    const moving = new Set(order);
    this.#commit({ profiles: profiles.map((p) => (moving.has(p.id) ? byId.get(order.shift()) : p)) });
  }

  touchProfiles(ids) {
    const touched = checkIds(ids);
    const { profiles } = this.#current;
    if (!profiles.some((p) => touched.has(p.id))) return;
    const now = Date.now();
    this.#commit({ profiles: profiles.map((p) => (touched.has(p.id) ? { ...p, lastOpenedAt: now } : p)) });
  }

  ensureRunnable(n) {
    checkCount(n);
    const runnable = () => this.#current.profiles.filter((p) => !p.paused);
    const missing = n - runnable().length;
    if (missing > 0) {
      const total = this.#current.profiles.length;
      if (total + missing > MAX_PROFILES) {
        const paused = total - runnable().length;
        throw new Error(`Only ${MAX_PROFILES - paused} browsers can open because ${paused} ${paused === 1 ? 'is' : 'are'} paused. Resume some or choose fewer.`);
      }
      this.createProfiles(missing);
    }
    return structuredClone(runnable().slice(0, n));
  }

  exportSetup() {
    const { settings, links, profiles } = this.#current;
    const { displayId, ...portable } = settings; // a monitor id means nothing on another PC
    return structuredClone({
      app: 'pokepings-launcher',
      version: FILE_VERSION,
      settings: portable,
      links: links.map(({ label, url }) => ({ label, url })),
      profiles: profiles.map(({ name, color, link }) => ({ name, color, link })),
    });
  }

  importSetup(setup) {
    const names = Object.keys(SECTIONS);
    const present = isObject(setup) ? names.filter((name) => setup[name] !== undefined) : [];
    if (!present.length || !present.every((name) => SECTIONS[name].valid(setup[name]))) {
      throw new Error('That file is not a PokePings Launcher setup.');
    }
    const ignore = () => {};
    const current = this.#current;
    const next = {};

    if (setup.settings) {
      const incoming = {};
      for (const key of Object.keys(SETTING_RULES)) if (key !== 'displayId') incoming[key] = setup.settings[key];
      next.settings = { ...current.settings, ...repairSettings(incoming, current.settings, ignore), displayId: current.settings.displayId };
    }
    if (setup.links) {
      next.links = repairLinks(setup.links, ignore).map(({ id, label, url }) => ({ id, label, url }));
      if (setup.links.length && !next.links.length) throw new Error('None of the links in that file can be used.');
      if (next.links.length > MAX_LINKS) throw new Error(`That file has more than ${MAX_LINKS} links.`);
    }
    if (setup.profiles) next.profiles = this.#mergeProfiles(setup.profiles.filter(isObject));
    this.#commit(next);
  }

  /** Writes now. Returns false when the disk refused; the data then waits in memory for the next try. */
  flush() {
    if (!this.#data) return true;
    if (!this.#dirty && fs.existsSync(this.#file)) return true;
    return this.#save(12);
  }

  get #current() {
    if (!this.#data) this.load();
    return this.#data;
  }

  #commit(changes) {
    this.#data = { ...this.#current, ...changes };
    this.#dirty = true;
    this.#schedule(SAVE_DELAY);
    this.emit('change');
  }

  #newProfile(existing) {
    return {
      id: newId(new Set(existing.map((p) => p.id))),
      name: lowestName(existing),
      color: rarestColor(existing),
      link: null,
      paused: false,
      createdAt: Date.now(),
      lastOpenedAt: null,
    };
  }

  // Matches by name, so importing the same file twice changes nothing.
  #mergeProfiles(incoming) {
    const profiles = [...this.#current.profiles];
    const unmatched = new Map(profiles.map((p, i) => [i, p.name.toLowerCase()]));
    for (const item of incoming) {
      const wanted = {};
      for (const [key, rule] of [['name', cutName], ['color', repairColor], ['link', PROFILE_RULES.link]]) {
        try { wanted[key] = rule(item[key]); } catch { /* keep what is there */ }
      }
      const match = [...unmatched].find(([, name]) => name === wanted.name?.toLowerCase());
      if (match) {
        unmatched.delete(match[0]);
        profiles[match[0]] = { ...profiles[match[0]], ...wanted };
      } else {
        profiles.push({ ...this.#newProfile(profiles), ...wanted });
      }
    }
    if (profiles.length > MAX_PROFILES && profiles.length > this.#current.profiles.length) {
      throw new Error(`Importing this would make ${profiles.length} browsers. The most you can have is ${MAX_PROFILES}.`);
    }
    return profiles;
  }

  /* Not restarted by later changes, so a steady stream of them cannot postpone the save. */
  #schedule(delay) {
    if (this.#timer) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      if (this.#dirty) this.#save(4);
    }, delay);
    this.#timer.unref();
  }

  #save(attempts) {
    clearTimeout(this.#timer);
    this.#timer = null;
    try {
      this.#write(attempts);
      this.#dirty = false;
      this.#failures = 0;
      return true;
    } catch (e) {
      this.#dirty = true;
      console.error('Could not save launcher.json:', e.message);
      this.#schedule(Math.min(MAX_RETRY_DELAY, 1000 * 2 ** this.#failures++));
      return false;
    }
  }

  #write(attempts) {
    const text = `${JSON.stringify(this.#data, null, 2)}\n`;
    fs.mkdirSync(this.#dir, { recursive: true });
    writeWhole(this.#tmp, text);
    if (this.#rescueFirst) this.#rescue(attempts);
    if (this.#goodText !== null && this.#goodText !== text) {
      try {
        writeWhole(`${this.#backup}.tmp`, this.#goodText);
        withRetry(() => fs.renameSync(`${this.#backup}.tmp`, this.#backup), attempts);
      } catch (e) {
        console.error('Could not update launcher.bak.json:', e.message);
      }
    }
    withRetry(() => fs.renameSync(this.#tmp, this.#file), attempts);
    this.#goodText = text;
  }

  #rescue(attempts) {
    const copy = path.join(this.#dir, `launcher.damaged-${Date.now()}.json`);
    try {
      withRetry(() => fs.copyFileSync(this.#file, copy), attempts);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    this.#rescueFirst = false;
    try {
      const copies = fs.readdirSync(this.#dir).filter((f) => /^launcher\.damaged-\d+\.json$/.test(f)).sort();
      for (const old of copies.slice(0, -DAMAGED_COPIES)) fs.rmSync(path.join(this.#dir, old), { force: true });
    } catch { /* tidying only */ }
  }

  // data is set only when the file holds at least one section we recognise.
  #read(file) {
    try {
      const { mtimeMs: time } = fs.statSync(file);
      const result = { exists: true, time };
      try {
        result.text = decode(withRetry(() => fs.readFileSync(file), 8));
        const data = JSON.parse(result.text);
        if (isObject(data) && Object.entries(SECTIONS).some(([name, { valid }]) => valid(data[name]))) result.data = data;
      } catch (e) {
        console.error(`Could not read ${path.basename(file)}:`, e.message);
      }
      return result;
    } catch {
      return { exists: false };
    }
  }
}

module.exports = { Store, PROFILE_COLORS, DEFAULTS };

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store, PROFILE_COLORS, DEFAULTS } = require('../../src/main/store');

function setup(t, files = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pokepings-store-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  t.mock.method(console, 'error', () => {});
  const at = (name) => path.join(dir, name);
  for (const [name, content] of Object.entries(files)) {
    fs.writeFileSync(at(name), typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content));
  }
  return {
    dir, at,
    open: () => new Store(dir).load(),
    json: (name = 'launcher.json') => JSON.parse(fs.readFileSync(at(name), 'utf8')),
    damaged: () => fs.readdirSync(dir).filter((f) => f.includes('damaged')),
  };
}

const profile = (extra) => ({
  id: 'aaaaaaaa1', name: 'Main', color: PROFILE_COLORS[2], link: null, paused: false, createdAt: 1000, lastOpenedAt: 2000, ...extra,
});
const saved = (extra) => ({ version: 1, settings: { ...DEFAULTS, count: 7 }, links: [{ id: 'link00001', label: 'Shop', url: 'https://shop.com/' }], profiles: [profile()], ...extra });
const locked = (code = 'EPERM') => Object.assign(new Error('locked'), { code });

test('first run gives the defaults and flush creates the file', (t) => {
  const s = setup(t);
  const store = s.open();
  assert.deepEqual(store.settings, DEFAULTS);
  assert.deepEqual(store.links.map(({ label, url }) => ({ label, url })), [{ label: 'PokePings', url: 'https://poke-pings.com' }]);
  assert.deepEqual(store.profiles, []);
  assert.equal(store.flush(), true);
  assert.equal(s.json().settings.count, 5);
});

test('everything survives a restart', (t) => {
  const s = setup(t);
  const store = s.open();
  store.updateSettings({ count: 12, layout: 'grid', displayId: 2528732444, url: 'shop.com/x' });
  store.addLink({ label: 'Shop', url: 'shop.com' });
  const [a] = store.createProfiles(3);
  store.updateProfile(a.id, { name: 'Main', link: 'a.com/b', paused: true });
  store.flush();
  const again = s.open();
  for (const key of ['settings', 'links', 'profiles']) assert.deepEqual(again[key], store[key]);
  assert.equal(again.settings.url, 'https://shop.com/x');
});

test('getters and return values are copies', (t) => {
  const store = setup(t).open();
  const [created] = store.createProfiles(1);
  created.name = 'x';
  store.profiles[0].name = 'x';
  store.settings.count = 99;
  store.links.length = 0;
  store.ensureRunnable(1)[0].name = 'x';
  assert.equal(store.profiles[0].name, 'Browser 1');
  assert.equal(store.settings.count, 5);
  assert.equal(store.links.length, 1);
});

test('using the store before load() never overwrites what is on disk', (t) => {
  const s = setup(t, { 'launcher.json': saved() });
  const store = new Store(s.dir);
  store.flush();
  store.updateSettings({ layout: 'grid' });
  store.flush();
  assert.equal(s.json().profiles[0].id, 'aaaaaaaa1');
  assert.equal(s.json().settings.count, 7);
});

test('broken main file: the backup is used, the broken file is kept aside, the backup survives', (t) => {
  const full = JSON.stringify(saved());
  for (const broken of ['', '{"settings":', full.slice(0, -20), Buffer.alloc(200), 'null', '[]', '5', '{}']) {
    const s = setup(t, { 'launcher.json': broken, 'launcher.bak.json': full });
    const store = s.open();
    assert.equal(store.settings.count, 7);
    assert.equal(store.profiles[0].id, 'aaaaaaaa1');
    store.flush();
    assert.equal(s.json().profiles[0].id, 'aaaaaaaa1');
    assert.equal(s.json('launcher.bak.json').profiles[0].id, 'aaaaaaaa1');
    assert.equal(s.damaged().length, 1);
    assert.equal(fs.readFileSync(s.at(s.damaged()[0])).length, Buffer.from(broken).length);
  }
});

test('missing main file with a backup uses the backup', (t) => {
  const s = setup(t, { 'launcher.bak.json': saved() });
  assert.equal(s.open().settings.count, 7);
});

test('both files broken gives defaults without throwing, and keeps the broken file', (t) => {
  const s = setup(t, { 'launcher.json': '{oops', 'launcher.bak.json': 'nope' });
  const store = s.open();
  assert.deepEqual(store.settings, DEFAULTS);
  store.flush();
  assert.equal(fs.readFileSync(s.at(s.damaged()[0]), 'utf8'), '{oops');
});

test('only the three newest damaged copies are kept', (t) => {
  const old = Object.fromEntries([1, 2, 3, 4].map((n) => [`launcher.damaged-100000000000${n}.json`, 'x']));
  const s = setup(t, { ...old, 'launcher.json': '{oops' });
  s.open().flush();
  assert.equal(s.damaged().length, 3);
  assert.ok(!s.damaged().includes('launcher.damaged-1000000000001.json'));
  assert.ok(!s.damaged().includes('launcher.damaged-1000000000002.json'));
});

test('the data folder path being unusable does not throw', (t) => {
  const s = setup(t, { blocker: 'a file' });
  const store = new Store(s.at('blocker')).load();
  store.updateSettings({ count: 9 });
  assert.equal(store.flush(), false);
  assert.equal(store.settings.count, 9);
});

test('hand-edited files with a BOM or saved as UTF-16 load', (t) => {
  const text = JSON.stringify(saved());
  for (const content of [`\ufeff${text}`, Buffer.from(`\ufeff${text}`, 'utf16le')]) {
    const s = setup(t, { 'launcher.json': content });
    assert.equal(s.open().settings.count, 7);
    assert.equal(s.damaged().length, 0);
  }
});

test('bad settings are repaired one by one', (t) => {
  const s = setup(t, { 'launcher.json': saved({
    settings: { url: 'javascript:alert(1)', count: 500, layout: 'spiral', displayId: 'x', delayMs: '250', restoreOnStart: 'yes', confirmCloseAll: false, search: 'google' },
  }) });
  const store = s.open();
  assert.deepEqual(store.settings, { ...DEFAULTS, count: 100, delayMs: 250, confirmCloseAll: false, search: 'google' });
  assert.equal(store.profiles.length, 1);
  store.flush();
  assert.equal(s.damaged().length, 1, 'the original is kept because something in it was dropped');
});

test('missing settings are filled in without calling the file damaged', (t) => {
  const s = setup(t, { 'launcher.json': saved({ settings: { count: 3 } }) });
  const store = s.open();
  assert.deepEqual(store.settings, { ...DEFAULTS, count: 3 });
  store.updateSettings({ count: 4 });
  store.flush();
  assert.equal(s.damaged().length, 0);
});

test('a section of the wrong type comes from the backup, the rest from the main file', (t) => {
  const s = setup(t, { 'launcher.json': saved({ profiles: 'oops', settings: { count: 9 } }), 'launcher.bak.json': saved() });
  const store = s.open();
  assert.equal(store.settings.count, 9);
  assert.equal(store.profiles[0].id, 'aaaaaaaa1');
});

test('bad profiles and links are repaired one by one', (t) => {
  const s = setup(t, { 'launcher.json': saved({
    links: [null, 'x', { url: 'data:text/html,x' }, { url: 'www.a.com' }, { id: 'link00001', label: 5, url: 'file:///C:/%ZZ.html' }, { id: 'link00001', label: 'B', url: 'https://b.com/' }],
    profiles: [
      null,
      profile({ name: '', color: '#ffc629', link: 'javascript:x', paused: 'no', createdAt: 'x', lastOpenedAt: -1 }),
      profile({ name: 'Copy' }),
      profile({ id: '../../etc', name: 'n'.repeat(500), color: PROFILE_COLORS[0].toUpperCase(), createdAt: '2026-01-01T00:00:00Z' }),
      { name: 'browser 1' },
    ],
  }) });
  const store = s.open();
  assert.deepEqual(store.links.map((l) => l.url), ['https://www.a.com/', 'file:///C:/%ZZ.html', 'https://b.com/']);
  assert.deepEqual(store.links.map((l) => l.label), ['a.com', '%ZZ.html', 'B']);
  assert.equal(new Set(store.links.map((l) => l.id)).size, 3);

  const [a, b, c, d] = store.profiles;
  assert.equal(store.profiles.length, 4);
  assert.equal(a.id, 'aaaaaaaa1', 'a usable id is never changed: it holds the logins');
  assert.equal(a.name, 'Browser 2');
  assert.deepEqual([a.link, a.paused, a.lastOpenedAt], [null, false, null]);
  assert.equal(b.name, 'Copy');
  assert.equal(c.name.length, 60);
  assert.equal(c.color, PROFILE_COLORS[0]);
  assert.equal(c.createdAt, Date.parse('2026-01-01T00:00:00Z'));
  assert.equal(d.name, 'browser 1');
  for (const p of store.profiles) {
    assert.match(p.id, /^[a-z0-9]{8,64}$/);
    assert.ok(PROFILE_COLORS.includes(p.color));
    assert.ok(Number.isFinite(p.createdAt));
  }
  assert.equal(new Set(store.profiles.map((p) => p.id)).size, 4);
});

test('fields from a newer version are kept', (t) => {
  const s = setup(t, { 'launcher.json': saved({
    version: 4, groups: [{ x: 1 }],
    settings: { ...DEFAULTS, theme: 'light' },
    links: [{ id: 'link00001', label: 'Shop', url: 'https://shop.com/', icon: 'a' }],
    profiles: [profile({ note: 'hi' })],
  }) });
  const store = s.open();
  store.updateSettings({ count: 2 });
  store.updateProfile('aaaaaaaa1', { name: 'New' });
  store.touchProfiles(['aaaaaaaa1']);
  store.flush();
  const out = s.json();
  assert.deepEqual([out.version, out.groups, out.settings.theme, out.links[0].icon, out.profiles[0].note], [4, [{ x: 1 }], 'light', 'a', 'hi']);
});

test('the backup holds the previous version', (t) => {
  const s = setup(t);
  const store = s.open();
  for (const count of [1, 2]) { store.updateSettings({ count }); store.flush(); }
  assert.equal(s.json().settings.count, 2);
  assert.equal(s.json('launcher.bak.json').settings.count, 1);
  assert.deepEqual(fs.readdirSync(s.dir).sort(), ['launcher.bak.json', 'launcher.json']);
});

test('saves are grouped, and steady changes cannot postpone them', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup(t);
  const store = s.open();
  store.updateSettings({ count: 1 });
  t.mock.timers.tick(200);
  assert.equal(fs.existsSync(s.at('launcher.json')), false);
  store.updateSettings({ count: 2 });
  t.mock.timers.tick(100);
  assert.equal(s.json().settings.count, 2);
});

test('a briefly locked file is retried', (t) => {
  const s = setup(t, { 'launcher.json': saved() });
  const store = s.open();
  const real = fs.renameSync;
  let refusals = 3;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to.endsWith('launcher.json') && refusals-- > 0) throw locked(['EPERM', 'EBUSY', 'EACCES'][refusals]);
    return real(from, to);
  });
  store.updateSettings({ count: 8 });
  assert.equal(store.flush(), true);
  assert.equal(s.json().settings.count, 8);
});

test('a file locked for longer is saved later, without losing the old one', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup(t, { 'launcher.json': saved() });
  const store = s.open();
  const rename = t.mock.method(fs, 'renameSync', () => { throw locked(); });
  store.updateSettings({ count: 8 });
  t.mock.timers.tick(300);
  assert.equal(s.json().settings.count, 7);
  rename.mock.restore();
  t.mock.timers.tick(1000);
  assert.equal(s.json().settings.count, 8);
});

test('a save that was still blocked at quit is picked up on the next start', (t) => {
  const s = setup(t, { 'launcher.json': saved() });
  const store = s.open();
  const rename = t.mock.method(fs, 'renameSync', () => { throw locked(); });
  store.updateSettings({ count: 8 });
  assert.equal(store.flush(), false);
  rename.mock.restore();
  const again = s.open();
  assert.equal(again.settings.count, 8);
  again.flush();
  assert.equal(s.json().settings.count, 8);
  assert.equal(s.json('launcher.bak.json').settings.count, 7);
});

test('a half-written or outdated temp file is ignored', (t) => {
  const s = setup(t, { 'launcher.json': saved(), 'launcher.json.tmp': '{"settings":{"count":1' });
  assert.equal(s.open().settings.count, 7);
  fs.writeFileSync(s.at('launcher.json.tmp'), JSON.stringify(saved({ settings: { count: 1 } })));
  fs.utimesSync(s.at('launcher.json.tmp'), 1000, 1000);
  assert.equal(s.open().settings.count, 7);
});

test('a main file that cannot be read is never replaced before it has been copied', (t) => {
  const s = setup(t, { 'launcher.json': saved(), 'launcher.bak.json': saved({ settings: { count: 6 } }) });
  const realRead = fs.readFileSync;
  const read = t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (String(file).endsWith('launcher.json')) throw locked('EBUSY');
    return realRead(file, ...rest);
  });
  const copy = t.mock.method(fs, 'copyFileSync', () => { throw locked('EBUSY'); });
  const store = s.open();
  assert.equal(store.settings.count, 6);
  assert.equal(store.flush(), false);
  read.mock.restore();
  assert.equal(s.json().settings.count, 7);
  copy.mock.restore();
  assert.equal(store.flush(), true);
  assert.equal(s.json(s.damaged()[0]).settings.count, 7);
});

test('updateSettings refuses bad values whole and ignores unknown ones', (t) => {
  const store = setup(t).open();
  let changes = 0;
  store.on('change', () => changes++);
  const bad = [{ count: 0 }, { count: 101 }, { count: 2.5 }, { count: '5' }, { layout: 'x' }, { delayMs: -1 }, { delayMs: 5001 }, { displayId: 'a' },
    { search: 'toString' }, { restoreOnStart: 1 }, { url: '' }, { url: 'javascript:alert(1)' }, { url: 'pikachu' }, null, []];
  for (const patch of bad) {
    assert.throws(() => store.updateSettings(patch && !Array.isArray(patch) ? { layout: 'grid', ...patch } : patch), /^Error: [A-Z].*\.$/, JSON.stringify(patch));
  }
  assert.deepEqual(store.settings, DEFAULTS);
  assert.equal(changes, 0);
  store.updateSettings({ nonsense: 1, count: undefined, displayId: null, url: 'https://poke-pings.com' });
  assert.deepEqual(store.settings, DEFAULTS);
  assert.equal(changes, 1);
});

test('links', (t) => {
  const store = setup(t).open();
  const link = store.addLink({ label: '  My \n shop ', url: 'shop.com/a' });
  assert.deepEqual({ ...link, id: '' }, { id: '', label: 'My shop', url: 'https://shop.com/a' });
  assert.equal(store.addLink({ label: ' ', url: 'www.shop.com' }).label, 'shop.com');
  assert.equal(store.addLink({ url: 'C:\\My Files\\page.html' }).label, 'page.html');
  assert.throws(() => store.addLink(), /Type a link first/);
  assert.throws(() => store.addLink({ label: 'x'.repeat(61), url: 'a.com' }), /60 characters/);
  store.removeLink(link.id);
  store.removeLink('missing');
  assert.equal(store.links.length, 3);
});

test('new profiles take the lowest free names and spread the colours', (t) => {
  const store = setup(t).open();
  const made = store.createProfiles(8);
  assert.deepEqual(made.map((p) => p.name), [1, 2, 3, 4, 5, 6, 7, 8].map((n) => `Browser ${n}`));
  assert.equal(new Set(made.map((p) => p.color)).size, 8);
  store.removeProfiles([made[1].id, made[4].id, 'missing']);
  const more = store.createProfiles(3);
  assert.deepEqual(more.map((p) => p.name), ['Browser 2', 'Browser 5', 'Browser 9']);
  assert.deepEqual(more.slice(0, 2).map((p) => p.color).sort(), [made[1].color, made[4].color].sort());
  for (const p of store.profiles) assert.match(p.id, /^[a-z0-9]{8,}$/);
});

test('never more than 100 profiles, and a refused request creates none', (t) => {
  const store = setup(t).open();
  store.createProfiles(98);
  assert.throws(() => store.createProfiles(3), /up to 100 browsers, and you already have 98/);
  for (const n of [0, -1, 1.5, '2', undefined]) assert.throws(() => store.createProfiles(n), /between 1 and 100/);
  assert.equal(store.profiles.length, 98);
});

test('updateProfile', (t) => {
  const store = setup(t).open();
  const [p] = store.createProfiles(1);
  assert.equal(store.updateProfile(p.id, { link: 'a.com' }).link, 'https://a.com/');
  assert.equal(store.updateProfile(p.id, { link: ' ' }).link, null);
  for (const patch of [{ name: ' ' }, { color: '#ffc629' }, { link: 'data:x,y' }, { paused: 0 }]) {
    assert.throws(() => store.updateProfile(p.id, { name: 'Changed', ...patch }));
  }
  store.updateProfile(p.id, { id: 'zzzzzzzzz', createdAt: 0 });
  assert.deepEqual(store.profiles, [p]);
  assert.throws(() => store.updateProfile('missing', { name: 'x' }), /no longer exists/);
});

test('reordering never loses a profile the caller did not mention', (t) => {
  const store = setup(t).open();
  const [a, b, c, d] = store.createProfiles(4).map((p) => p.id);
  const order = () => store.profiles.map((p) => p.id);
  store.reorderProfiles([c, b, a]);
  assert.deepEqual(order(), [c, b, a, d]);
  store.reorderProfiles([d, 'missing', c, d]);
  assert.deepEqual(order(), [d, b, a, c]);
  assert.throws(() => store.reorderProfiles('x'), /could not be read/);
});

test('ensureRunnable skips paused profiles and creates only what is missing', (t) => {
  const store = setup(t).open();
  const [a, b, c] = store.createProfiles(3);
  store.updateProfile(b.id, { paused: true });
  assert.deepEqual(store.ensureRunnable(1).map((p) => p.id), [a.id]);
  const four = store.ensureRunnable(4);
  assert.deepEqual(four.slice(0, 2).map((p) => p.id), [a.id, c.id]);
  assert.equal(four.length, 4);
  assert.equal(store.profiles.length, 5);
  assert.throws(() => store.ensureRunnable(100), /Only 99 browsers can open because 1 is paused/);
  assert.equal(store.profiles.length, 5);
});

test('touchProfiles sets the time', (t) => {
  const store = setup(t).open();
  const [a, b] = store.createProfiles(2);
  store.touchProfiles([a.id]);
  assert.ok(store.profiles[0].lastOpenedAt >= a.createdAt);
  assert.equal(store.profiles.find((p) => p.id === b.id).lastOpenedAt, null);
});

test('export and import between two PCs', (t) => {
  const from = setup(t).open();
  from.updateSettings({ count: 9, displayId: 5 });
  from.addLink({ label: 'Shop', url: 'shop.com' });
  const made = from.createProfiles(3);
  from.updateProfile(made[0].id, { name: 'Main', link: 'a.com' });
  from.updateProfile(made[1].id, { color: PROFILE_COLORS[7] });
  const file = JSON.parse(JSON.stringify(from.exportSetup()));
  assert.ok(!JSON.stringify(file).includes(made[0].id), 'ids stay on this PC');

  const to = setup(t).open();
  const [mine, other] = to.createProfiles(2);
  to.updateProfile(mine.id, { name: 'Keep me' });
  to.updateSettings({ displayId: 1 });
  for (let i = 0; i < 2; i++) { // a second import changes nothing
    to.importSetup(file);
    assert.deepEqual(to.settings, { ...from.settings, displayId: 1 });
    assert.deepEqual(to.links.map((l) => l.label), ['PokePings', 'Shop']);
    assert.deepEqual(to.profiles.map((p) => p.name), ['Keep me', 'Browser 2', 'Main', 'Browser 3']);
  }
  assert.equal(to.profiles[1].id, other.id, 'a match by name keeps its logins');
  assert.equal(to.profiles[1].color, PROFILE_COLORS[7]);
  assert.equal(to.profiles[2].link, 'https://a.com/');
});

test('a bad import changes nothing, single bad entries are skipped', (t) => {
  const store = setup(t).open();
  store.createProfiles(60);
  const before = [store.settings, store.links, store.profiles];
  const bad = [null, [], 'x', {}, { name: 'package.json' }, { links: 'x' }, { settings: { count: 3 }, profiles: {} },
    { settings: { count: 3 }, links: [{ url: 'javascript:x' }] },
    { settings: { count: 3 }, profiles: Array.from({ length: 41 }, (_, i) => ({ name: `New ${i}` })) }];
  for (const file of bad) assert.throws(() => store.importSetup(file), /^Error: [A-Z].*\.$/);
  assert.deepEqual([store.settings, store.links, store.profiles], before);

  store.importSetup({ settings: { count: 3, layout: 'x' }, links: [{ url: 'javascript:x' }, { url: 'a.com' }], profiles: [null, { name: 'New', color: 'red', link: 'javascript:x' }] });
  assert.equal(store.settings.count, 3);
  assert.equal(store.settings.layout, 'stack');
  assert.deepEqual(store.links.map((l) => l.url), ['https://a.com/']);
  assert.equal(store.profiles.length, 61);
  assert.equal(store.profiles.at(-1).link, null);
});

test('profile colours are distinct, readable and leave yellow alone', () => {
  const linear = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const luminance = (hex) => linear(hex).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  const oklab = (hex) => {
    const [r, g, b] = linear(hex);
    const l = Math.cbrt(0.4122 * r + 0.5363 * g + 0.0514 * b), m = Math.cbrt(0.2119 * r + 0.6807 * g + 0.1074 * b), s = Math.cbrt(0.0883 * r + 0.2817 * g + 0.63 * b);
    return [0.2105 * l + 0.7936 * m - 0.0041 * s, 1.978 * l - 2.4286 * m + 0.4506 * s, 0.0259 * l + 0.7828 * m - 0.8087 * s];
  };
  assert.equal(PROFILE_COLORS.length, 8);
  const all = [...PROFILE_COLORS, '#ffc629'];
  all.forEach((a, i) => {
    assert.match(a, /^#[0-9a-f]{6}$/);
    assert.ok((luminance(a) + 0.05) / (luminance('#13101f') + 0.05) > 4.5, a);
    for (const b of all.slice(i + 1)) assert.ok(Math.hypot(...oklab(a).map((v, k) => v - oklab(b)[k])) > 0.11, `${a} ${b}`);
  });
});

test('the module runs without Electron', () => {
  assert.doesNotMatch(fs.readFileSync(require.resolve('../../src/main/store'), 'utf8'), /require\('electron'\)/);
});

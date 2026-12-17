'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WhatsNew } = require('../../src/main/whatsnew');

const notes = { '1.4.0': ['four'], '1.3.0': ['three'], '1.2.0': ['two'], '2.0.0': ['future'] };
const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pp-wn-'));

test('a fresh install shows nothing and remembers its version', () => {
  const d = dir();
  const w = new WhatsNew({ dir: d, version: '1.4.0', existing: false, notes });
  assert.equal(w.pending, null);
  assert.equal(fs.readFileSync(path.join(d, 'seen-version.txt'), 'utf8'), '1.4.0');
});

test('an update shows every version since the last one seen, newest first, once', () => {
  const d = dir();
  fs.writeFileSync(path.join(d, 'seen-version.txt'), '1.2.0');
  const w = new WhatsNew({ dir: d, version: '1.4.0', existing: true, notes });
  assert.deepEqual(w.pending.map((p) => p.version), ['1.4.0', '1.3.0']);
  w.dismiss();
  assert.equal(new WhatsNew({ dir: d, version: '1.4.0', existing: true, notes }).pending, null);
});

test('someone updating from before this feature sees the notes up to their version', () => {
  const w = new WhatsNew({ dir: dir(), version: '1.3.0', existing: true, notes });
  assert.deepEqual(w.pending.map((p) => p.version), ['1.3.0', '1.2.0']);
});

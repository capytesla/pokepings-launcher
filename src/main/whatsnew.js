'use strict';
/**
 * "What's new": after an update, the launcher shows the notes of every version newer than the last one this person
 * saw (src/whats-new.json). A fresh install shows nothing; it starts counting from its own version.
 */
const fs = require('node:fs');
const path = require('node:path');

const NOTES = require('../whats-new.json');

const parts = (v) => String(v).split('.').map((n) => Number.parseInt(n, 10) || 0);
function newer(a, b) {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

class WhatsNew {
  /** `existing`: the app had data before this start, so this is an update and not a fresh install. */
  constructor({ dir, version, existing, notes = NOTES }) {
    this.file = path.join(dir, 'seen-version.txt');
    this.version = version;
    let seen = null;
    try { seen = fs.readFileSync(this.file, 'utf8').trim() || null; } catch { /* first start of this feature */ }
    if (!seen && !existing) { this.save(); this.pending = null; return; }
    const list = Object.keys(notes)
      .filter((v) => newer(v, seen ?? '0.0.0') && !newer(v, version))
      .sort((a, b) => (newer(a, b) ? -1 : 1))
      .map((v) => ({ version: v, notes: notes[v].filter((n) => typeof n === 'string') }));
    this.pending = list.length ? list : null;
    if (!this.pending && seen !== version) this.save();
  }

  save() {
    try { fs.writeFileSync(this.file, this.version); } catch (error) { console.error('Could not save the seen version:', error.message); }
  }

  dismiss() {
    this.pending = null;
    this.save();
  }
}

module.exports = { WhatsNew, newer };

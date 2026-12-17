'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { parseVmStat } = require('../../src/main/memory');

test("a Mac's available memory counts its cache, not only the free pages", () => {
  const out = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               12000.
Pages active:                            400000.
Pages inactive:                          380000.
Pages speculative:                         8000.
Pages throttled:                              0.
Pages wired down:                        150000.
Pages purgeable:                          20000.`;
  assert.equal(parseVmStat(out), (12000 + 380000 + 8000 + 20000) * 16384);
  assert.equal(parseVmStat('nonsense'), null);
});

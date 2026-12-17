'use strict';
/**
 * Memory the system could give the browsers. On Windows that is os.freemem(). macOS keeps most "free" memory busy as
 * file cache that it hands back on demand, so there it is free + inactive + speculative + purgeable pages (vm_stat),
 * which is what Activity Monitor's "memory available" adds up to.
 */
const os = require('node:os');
const { execFile } = require('node:child_process');

/** Bytes available, from the output of macOS's vm_stat; null if it cannot be read. */
function parseVmStat(text) {
  const page = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  if (!page) return null;
  const pages = (name) => Number(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text)?.[1] ?? 0);
  const total = pages('Pages free') + pages('Pages inactive') + pages('Pages speculative') + pages('Pages purgeable');
  return total ? total * page : null;
}

let cached = null;
let reading = false;
function refresh() {
  if (reading) return;
  reading = true;
  execFile('/usr/bin/vm_stat', { timeout: 2000 }, (error, stdout) => {
    reading = false;
    if (!error) cached = parseVmStat(stdout);
  });
}

/** Free memory in bytes. On a Mac the vm_stat figure from the last read; it is read again in the background. */
function freeBytes(platform = process.platform) {
  if (platform !== 'darwin') return os.freemem();
  refresh();
  return cached ?? os.freemem();
}

module.exports = { freeBytes, parseVmStat };

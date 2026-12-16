// Checks the packed app: fuses, package contents, and that it starts, stays up and writes its data file.
// Usage: node scripts/smoke-packed.mjs [path to the EXE]   (default: dist/win-unpacked)
import assert from 'node:assert/strict';
import { execFileSync, execSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { FuseState, FuseV1Options, getCurrentFuseWire } from '@electron/fuses';

const STAY_UP_MS = 6000;
const DATA_FILE_MS = 20_000;

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const exe = path.resolve(process.argv[2] ?? path.join(root, 'dist/win-unpacked/PokePings Launcher.exe'));
assert.ok(existsSync(exe), `Not found: ${exe}. Run "npm run pack" first.`);

const fuses = await getCurrentFuseWire(exe);
const expected = {
  RunAsNode: FuseState.DISABLE,
  EnableNodeOptionsEnvironmentVariable: FuseState.DISABLE,
  EnableNodeCliInspectArguments: FuseState.DISABLE,
  OnlyLoadAppFromAsar: FuseState.ENABLE,
  EnableEmbeddedAsarIntegrityValidation: FuseState.ENABLE,
  EnableCookieEncryption: FuseState.ENABLE,
};
for (const [name, state] of Object.entries(expected)) {
  assert.equal(fuses[FuseV1Options[name]], state, `Fuse ${name} is not ${FuseState[state]}`);
}
console.log('Fuses are set.');

const dir = path.dirname(exe);
for (const name of ['LICENSE.txt', 'THIRD_PARTY_NOTICES.txt', 'LICENSE.electron.txt', 'LICENSES.chromium.html']) {
  assert.ok(existsSync(path.join(dir, name)), `${name} is missing from the package`);
}
const asar = createRequire(createRequire(import.meta.url).resolve('electron-builder'))('@electron/asar');
// Only our own code and the production dependencies (the updater and what it needs) may be packed.
const production = new Set(execSync('npm ls --all --omit=dev --parseable', { encoding: 'utf8' }).split(/\r?\n/)
  .map((line) => /node_modules[\\/]((?:@[^\\/]+[\\/])?[^\\/]+)$/.exec(line)?.[1].replaceAll('\\', '/')).filter(Boolean));
const packed = asar.listPackage(path.join(dir, 'resources/app.asar')).map((file) => file.replaceAll('\\', '/'));
const modules = new Set(packed.map((file) => /\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(file)?.[1]).filter(Boolean));
const extra = packed.filter((file) => !/^\/(src(\/.*)?|package\.json|node_modules(\/.*)?)$/.test(file));
assert.deepEqual(extra, [], 'Unexpected files in app.asar');
assert.deepEqual([...modules].filter((name) => !production.has(name)), [], 'Packed modules that are not production dependencies');
assert.ok(modules.has('electron-updater'), 'The updater is missing');
// app-update.yml comes with the installer build only; the app sets its update feed itself (src/main/updates.js).
const resources = readdirSync(path.join(dir, 'resources')).filter((name) => name !== 'app-update.yml');
assert.deepEqual(resources, ['app.asar'], 'Unexpected files in resources');
console.log('Package contents are as expected.');

const dataDir = mkdtempSync(path.join(os.tmpdir(), 'pokepings-smoke-'));
const dataFile = path.join(dataDir, 'launcher.json');
const env = { ...process.env, POKEPINGS_DATA_DIR: dataDir };
delete env.ELECTRON_RUN_AS_NODE;

const started = Date.now();
const child = spawn(exe, ['--minimized'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let output = '';
child.stdout.on('data', (d) => { output += d; });
child.stderr.on('data', (d) => { output += d; });
let ended = null;
child.on('error', (e) => { ended = e.message; });
child.on('exit', (code, signal) => { ended ??= `exit code ${code ?? signal}`; });

try {
  while (!ended && (Date.now() - started < STAY_UP_MS || !existsSync(dataFile))) {
    assert.ok(Date.now() - started < DATA_FILE_MS, `The app did not create ${path.basename(dataFile)}`);
    await sleep(200);
  }
  assert.equal(ended, null, `The app stopped by itself: ${ended}`);
  // Electron shows a dialog and keeps running when the main process throws, so "still up" is not enough.
  assert.doesNotMatch(output, /Uncaught|Error:|JavaScript error/, 'The app reported an error');
  console.log(`The app is running and created ${path.basename(dataFile)}.`);
} catch (e) {
  console.error(e.message);
  if (output) console.error(`--- app output ---\n${output}`);
  process.exitCode = 1;
} finally {
  // Only the process started above and its own children.
  if (!ended) {
    try { execFileSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* already gone */ }
  }
  try { rmSync(dataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch { console.warn(`Could not remove ${dataDir}`); }
}

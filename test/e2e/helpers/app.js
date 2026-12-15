'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { _electron } = require('playwright-core');
const { startSite } = require('./server');

const ROOT = path.resolve(process.env.POKEPINGS_E2E_APP || path.join(__dirname, '../../..'));
const COLLECTOR = path.join(__dirname, 'collector.js');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Repeats `fn` until `ok(value)` holds; the last value goes into the error. */
async function until(what, fn, ok = Boolean, timeout = 15_000) {
  const end = Date.now() + timeout;
  let value;
  let error;
  do {
    try { value = await fn(); error = undefined; if (ok(value)) return value; } catch (e) { error = e; }
    await sleep(100);
  } while (Date.now() < end);
  throw new Error(`Timed out after ${timeout} ms waiting for ${what}. Last: ${error ? error.message : JSON.stringify(value)}`);
}

// Main processes this test file started and that may still run.
const running = new Set();
const killTree = (pid) => { try { execFileSync('taskkill', ['/F', '/T', '/PID', String(pid)], { stdio: 'ignore' }); } catch {} };
process.on('exit', () => { for (const pid of running) killTree(pid); });

/** Helper processes that outlived the main process. Their command line carries our unique data folder. */
function sweep(dataDir) {
  const script = `Get-CimInstance Win32_Process -Filter "Name='electron.exe'" | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:E2E_DIR) } | ForEach-Object { $_.ProcessId }`;
  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { env: { ...process.env, E2E_DIR: dataDir }, encoding: 'utf8' });
  const pids = out.split(/\s+/).filter(Boolean).map(Number);
  pids.forEach(killTree);
  return pids;
}

function appEnv(dataDir) {
  const env = { ...process.env, POKEPINGS_DATA_DIR: dataDir, POKEPINGS_E2E_LOG: path.join(path.dirname(dataDir), 'e2e.log') };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  delete env.NODE_TEST_CONTEXT;
  return env;
}

class TestApp {
  constructor(electron, pid, dataDir) { Object.assign(this, { electron, pid, dataDir }); }

  /** Runs fn(electron, arg) in the main process. */
  main(fn, arg) { return this.electron.evaluate(fn, arg); }

  launcher() {
    return until('the launcher page', () => this.electron.windows().find((p) => /\/launcher\/index\.html/.test(p.url())));
  }

  /** window.pokepings[method](...args) in the launcher page. */
  async call(method, ...args) {
    const page = await this.launcher();
    return page.evaluate(([m, a]) => window.pokepings[m](...a), [method, args]);
  }

  state() { return this.call('getState'); }
  untilState(what, ok, timeout) { return until(what, () => this.state(), ok, timeout); }

  /** Every PokePings browser window: profile id, bounds, UI view and tab views. */
  async browsers() {
    const windows = await this.main(({ BaseWindow }) => {
      const views = (view) => view.children.flatMap((v) => [
        ...(v.webContents && !v.webContents.isDestroyed() ? [{
          wc: v.webContents.id, url: v.webContents.getURL(), title: v.webContents.getTitle(), loading: v.webContents.isLoading(),
          visible: v.getVisible(), bounds: v.getBounds(), storage: v.webContents.session.storagePath || '',
        }] : []), ...views(v)]);
      return BaseWindow.getAllWindows().filter((w) => !w.isDestroyed()).sort((a, b) => a.id - b.id).map((w) => ({
        id: w.id, bounds: w.getBounds(), normalBounds: w.getNormalBounds(), maximized: w.isMaximized(), visible: w.isVisible(),
        minimized: w.isMinimized(), views: views(w.contentView),
      }));
    });
    return windows.flatMap((w) => {
      const ui = w.views.find((v) => /\/browser\/index\.html/.test(v.url));
      if (!ui) return [];
      const tabs = w.views.filter((v) => v !== ui);
      const profileId = tabs.map((t) => /[\\/]pp-([^\\/]+)[\\/]?$/.exec(t.storage)?.[1]).find(Boolean) ?? null;
      return [{ ...w, ui: ui.wc, tabs, profileId }];
    });
  }

  /** Waits for exactly n visible browsers whose tabs have all finished loading. */
  untilBrowsers(n, timeout = 25_000) {
    return until(`${n} loaded browsers`, () => this.browsers(),
      (list) => list.length === n && list.every((b) => b.visible && b.tabs.length && b.tabs.every((t) => t.url && !t.loading)), timeout);
  }

  /** Evaluates code in any web contents, in the page's own world. */
  js(wc, code) {
    return this.main(({ webContents }, [id, source]) => Promise.race([
      webContents.fromId(id).executeJavaScript(source, true),
      new Promise((_, reject) => setTimeout(() => reject(new Error('page did not answer in 10 s')), 10_000)),
    ]), [wc, code]);
  }

  uiState(browser) { return this.js(browser.ui, 'window.browserUI.getState()'); }
  command(browser, name, payload) { return this.js(browser.ui, `Promise.resolve(window.browserUI.command(${JSON.stringify(name)}, ${JSON.stringify(payload ?? {})})).then(() => null)`); }

  /** { profileId: { tabs: [url], active: url } }, error pages reported as the address they stand for. */
  async sessionShape() {
    const shape = {};
    for (const b of await this.browsers()) {
      const s = await this.uiState(b);
      shape[s.profile.id] = { tabs: s.tabs.map((t) => realUrl(t.url)), active: realUrl(s.tabs.find((t) => t.id === s.activeId)?.url) };
    }
    return shape;
  }

  async exited(timeout = 10_000) {
    await until('the app process to exit', () => !alive(this.pid), Boolean, timeout);
    running.delete(this.pid);
  }

  /** Normal quit. */
  async quit() {
    if (!alive(this.pid)) return this.exited();
    await Promise.race([this.electron.close().catch(() => {}), sleep(10_000)]);
    await this.exited(3000);
  }

  /** What a crash or the Task Manager does: only the main process is killed, and it gets no say. */
  async hardKill() {
    execFileSync('taskkill', ['/F', '/PID', String(this.pid)], { stdio: 'ignore' });
    await this.exited();
    await sleep(500); // helper processes notice and let go of the profile folders
  }

  destroy() { if (alive(this.pid)) killTree(this.pid); running.delete(this.pid); }
}

function realUrl(url) {
  return url?.startsWith('pokepings://error') ? new URL(url).searchParams.get('url') : url;
}

async function startApp({ dataDir, args = [] }) {
  const electron = await _electron.launch({
    cwd: ROOT, env: appEnv(dataDir), timeout: 30_000,
    // Nothing but this PC can be reached, whatever a test or the app does.
    args: ['--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1 , EXCLUDE localhost', ...args, '-r', COLLECTOR, ROOT],
  });
  const pid = await electron.evaluate(() => process.pid); // electron.process() is the shell Playwright wraps around it
  running.add(pid);
  const app = new TestApp(electron, pid, dataDir);
  try {
    const page = await app.launcher();
    await page.waitForFunction(() => window.pokepings && document.readyState === 'complete', null, { timeout: 15_000 });
  } catch (e) {
    app.destroy();
    throw e;
  }
  return app;
}

/** The app exactly as a user starts it: Playwright's own Chromium switches turn background networking off and would hide it. */
function spawnPlain({ dataDir, args = [] }) {
  const child = spawn(require('electron'), [...args, '-r', COLLECTOR, ROOT], { cwd: ROOT, env: appEnv(dataDir), stdio: ['ignore', 'pipe', 'pipe'] });
  running.add(child.pid);
  child.output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { child.output += d; });
  child.once('exit', () => running.delete(child.pid));
  return child;
}

/**
 * One test with its own data folder and local site. Everything started is cleaned up, and any error in the main
 * process, a preload or one of our own pages fails the test even if its assertions passed.
 */
function scenario(name, fn, { timeout = 120_000, allow = null } = {}) {
  test(name, { timeout }, async (t) => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pokepings-e2e-'));
    const dataDir = path.join(temp, 'data');
    fs.mkdirSync(dataDir);
    const log = path.join(temp, 'e2e.log');
    const records = (kind) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [])
      .filter((r) => r.kind === kind).map((r) => r.detail);
    const site = await startSite();
    const apps = [];
    const ctx = {
      t, temp, dataDir, site, records,
      start: async (options) => { const app = await startApp({ dataDir, ...options }); apps.push(app); return app; },
    };
    let failure;
    try { await fn(ctx); } catch (e) { failure = e; }
    try {
      if (!failure) for (const app of apps) if (alive(app.pid)) await app.quit();
    } catch (e) { failure = e; }
    for (const app of apps) app.destroy();
    await site.stop();
    let errors = [...records('error'), ...records('gone')];
    if (allow) errors = errors.filter((e) => !allow.test(e));
    for (const line of records('console')) t.diagnostic(`console error: ${line}`);
    for (let i = 0; ; i++) { // Windows lets go of the files a moment after the processes are gone
      try { fs.rmSync(temp, { recursive: true, force: true }); break; } catch (e) {
        if (i === 10) sweep(dataDir);
        if (i === 20) { t.diagnostic(`could not remove ${temp}: ${e.message}`); break; }
        await sleep(250);
      }
    }
    if (failure) {
      if (errors.length) failure.message += `\nErrors inside the app:\n${errors.join('\n')}`;
      throw failure;
    }
    assert.deepEqual(errors, [], 'the app reported errors while the test ran');
  });
}

module.exports = { scenario, spawnPlain, sleep, until, alive, realUrl, killTree, ROOT };

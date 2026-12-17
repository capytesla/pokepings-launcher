'use strict';
const { EventEmitter } = require('node:events');

const FIRST_CHECK_MS = 15_000;          // after start, so it never slows the launcher down
const CHECK_EVERY_MS = 4 * 60 * 60_000;
const RELEASES_PAGE = 'https://github.com/capytesla/pokepings-launcher/releases/latest';
// Set here rather than read from app-update.yml, which only the installer build gets: the portable EXE checks too.
const FEED = { provider: 'github', owner: 'capytesla', repo: 'pokepings-launcher', releaseType: 'release' };

/**
 * Finds new versions on the project's GitHub releases.
 *
 * The installed app downloads one in the background and installs it when the app restarts. The portable EXE cannot
 * replace itself, so it only says that a new version is out and links to the download.
 *
 * state.status: 'idle' | 'checking' | 'downloading' | 'ready' (installed on restart) | 'available' (portable) | 'error'
 */
class Updates extends EventEmitter {
  constructor({
    // The Mac app is not signed yet, and macOS only lets a signed app replace itself: it says when one is out instead.
    app, store, shell, portable = Boolean(process.env.PORTABLE_EXECUTABLE_DIR) || process.platform === 'darwin',
    // Required only when a check runs, so a copy that never checks never loads it. Tests pass their own.
    loadUpdater = () => require('electron-updater').autoUpdater,
  }) {
    super();
    this.loadUpdater = loadUpdater;
    this.app = app;
    this.store = store;
    this.shell = shell;
    this.portable = portable;
    this.updater = null;
    this.timer = null;
    this.state = { status: 'idle', version: null, percent: 0, portable, checkedAt: null };
  }

  /** Only a packaged build updates itself; a copy run from the source code never goes online for this. */
  get supported() { return this.app.isPackaged || Boolean(process.env.POKEPINGS_UPDATE_FEED); }

  start() {
    if (!this.supported) return;
    this.timer = setTimeout(() => this.tick(), FIRST_CHECK_MS);
    this.timer.unref?.();
  }

  tick() {
    if (this.store.settings.autoUpdate) this.check().catch(() => {});
    this.timer = setTimeout(() => this.tick(), CHECK_EVERY_MS);
    this.timer.unref?.();
  }

  load() {
    if (this.updater) return this.updater;
    const autoUpdater = this.loadUpdater();
    const feed = process.env.POKEPINGS_UPDATE_FEED; // tests only: a local folder served over http
    autoUpdater.setFeedURL(feed ? { provider: 'generic', url: feed } : FEED);
    autoUpdater.autoDownload = !this.portable;
    autoUpdater.autoInstallOnAppQuit = !this.portable;
    autoUpdater.allowPrerelease = false;
    autoUpdater.allowDowngrade = false;
    autoUpdater.logger = null;
    autoUpdater.on('checking-for-update', () => this.set({ status: 'checking' }));
    autoUpdater.on('update-not-available', () => this.set({ status: 'idle', version: null }));
    autoUpdater.on('update-available', (info) => this.set({ status: this.portable ? 'available' : 'downloading', version: info.version, percent: 0 }));
    autoUpdater.on('download-progress', (p) => this.set({ status: 'downloading', percent: Math.round(p.percent) }));
    autoUpdater.on('update-downloaded', (info) => this.set({ status: 'ready', version: info.version, percent: 100 }));
    autoUpdater.on('error', (error) => {
      console.error('Update check failed:', error?.message ?? error);
      // A version that is ready stays ready; anything else is simply tried again later.
      if (this.state.status !== 'ready') this.set({ status: 'error' });
    });
    this.updater = autoUpdater;
    return autoUpdater;
  }

  /** Checks now. Resolves once the check (not the download) is done. */
  async check() {
    if (!this.supported) throw new Error('Updates only work in the installed or portable app.');
    if (['checking', 'downloading', 'ready'].includes(this.state.status)) return;
    this.set({ checkedAt: Date.now() });
    try {
      await this.load().checkForUpdates();
    } catch (error) {
      if (this.state.status !== 'ready') this.set({ status: 'error' });
      throw error;
    }
  }

  /** Restarts into the downloaded version. `beforeQuit` runs first, so the open browsers can come back. */
  install(beforeQuit) {
    if (this.state.status !== 'ready') throw new Error('There is no update ready yet.');
    beforeQuit?.();
    // Silent: the installer shows no pages. Then it starts the new version.
    setImmediate(() => this.updater.quitAndInstall(true, true));
  }

  openDownloadPage() { return this.shell.openExternal(RELEASES_PAGE); }

  set(changes) {
    this.state = { ...this.state, ...changes };
    this.emit('change');
  }
}

module.exports = { Updates, RELEASES_PAGE };

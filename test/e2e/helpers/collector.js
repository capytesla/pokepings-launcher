'use strict';
// Loaded into the main process before the app (electron -r). Records every error to a file that survives a hard
// kill, and keeps native dialogs, other programs and the real Downloads folder out of the tests.
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { app, dialog, shell } = require('electron');

const logFile = process.env.POKEPINGS_E2E_LOG;
const record = (kind, detail) => fs.appendFileSync(logFile, `${JSON.stringify({ kind, detail: String(detail) })}\n`);

// A listener also stops Electron from showing its own blocking error box.
process.on('uncaughtException', (e) => record('error', `uncaughtException: ${e?.stack || e}`));
process.on('unhandledRejection', (e) => record('error', `unhandledRejection: ${e?.stack || e}`));

const OWN_PAGES = /\/renderer\/(launcher|browser)\/|^pokepings:/;
app.on('web-contents-created', (_event, wc) => {
  wc.on('preload-error', (_e, file, error) => record('error', `preload-error ${file}: ${error?.stack || error}`));
  wc.on('render-process-gone', (_e, details) => {
    if (details.reason !== 'clean-exit') record('gone', `${details.reason} ${wc.isDestroyed() ? '' : wc.getURL()}`);
  });
  wc.on('console-message', (event) => {
    if (event.level === 'error' && OWN_PAGES.test(event.sourceId || '')) {
      record(/Uncaught/.test(event.message) ? 'error' : 'console', `${event.message} (${event.sourceId}:${event.lineNumber})`);
    }
  });
});

const downloads = path.join(path.dirname(logFile), 'downloads');
fs.mkdirSync(downloads, { recursive: true });
app.setPath('downloads', downloads);
app.on('session-created', (ses) => {
  // Registered before the app's own handler, so this path is only used when the app would open a Save dialog.
  ses.on('will-download', (_e, item) => item.setSavePath(path.join(downloads, item.getFilename())));
});

for (const name of ['showMessageBox', 'showOpenDialog', 'showSaveDialog', 'showErrorBox']) {
  for (const method of [name, `${name}Sync`]) {
    if (typeof dialog[method] !== 'function') continue;
    dialog[method] = (...args) => {
      const options = args.find((a) => a && typeof a === 'object' && !a.webContents && !a.contentView);
      record('dialog', `${method} ${JSON.stringify(options ?? args)}`);
      if (name === 'showErrorBox') return undefined;
      const answer = name === 'showMessageBox' ? { response: 0, checkboxChecked: false } : { canceled: true, filePaths: [], filePath: '' };
      if (method.endsWith('Sync')) return name === 'showMessageBox' ? 0 : undefined;
      return Promise.resolve(answer);
    };
  }
}
shell.openExternal = async (url) => record('external', url);
shell.openPath = async (target) => { record('external', target); return ''; };

// Node's own sockets do not go through Chromium's proxy setting, so the idle test needs them listed separately.
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof options === 'object' ? options?.host : args[1];
  if (!options?.path && host && !/^(localhost|127\.|::1|\[::1\])/.test(host)) record('socket', `${host}:${options.port ?? args[0]}`);
  return connect.apply(this, args);
};

// POKEPINGS_E2E_DISPLAY="x,y" runs the whole suite on the monitor containing that point, so test windows stay off
// the monitor the person at the PC is using. The app then treats that monitor as the main one.
const testPoint = process.env.POKEPINGS_E2E_DISPLAY;
if (testPoint) {
  const [x, y] = testPoint.split(',').map(Number);
  app.whenReady().then(() => {
    const { screen, BrowserWindow } = require('electron');
    const target = () => screen.getDisplayNearestPoint({ x, y });
    const realPrimary = screen.getPrimaryDisplay.bind(screen);
    screen.getPrimaryDisplay = () => target() ?? realPrimary();
    const moveOnto = (win) => {
      const area = target().workArea;
      const b = win.getBounds();
      const width = Math.min(b.width, area.width);
      const height = Math.min(b.height, area.height);
      win.setBounds({ x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height });
    };
    app.on('browser-window-created', (_e, win) => moveOnto(win));
    for (const win of BrowserWindow.getAllWindows()) moveOnto(win);
  });
}

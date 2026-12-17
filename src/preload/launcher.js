'use strict';
const { contextBridge, ipcRenderer } = require('electron');

// Sandboxed preloads cannot load other files, so this list is repeated in src/main/ipc.js. A unit test compares them.
const METHODS = [
  'getState', 'launch', 'cancelLaunch', 'saveSettings', 'addLink', 'removeLink',
  'createProfiles', 'updateProfile', 'removeProfiles', 'reorderProfiles', 'clearProfileData',
  'openBrowser', 'focusBrowser', 'closeBrowser', 'reloadBrowser',
  'closeAll', 'reloadAll', 'navigateAll', 'focusAll', 'arrange',
  'restoreSession', 'dismissSession', 'dismissWhatsNew',
  'exportSetup', 'importSetup', 'openDataFolder', 'openExternal',
  'checkUpdates', 'installUpdate', 'openDownloadPage',
  'startBatch', 'batchDone', 'stopBatch', 'clearBatch', 'holdBrowser',
  'showHeld', 'dropHeld', 'dropAllHeld', 'copyHeldLink', 'openHeldExternal', 'clearAllCookies',
];

async function invoke(channel, args) {
  try {
    return await ipcRenderer.invoke(channel, ...args);
  } catch (error) {
    throw new Error(String(error?.message ?? error).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, ''));
  }
}

const api = Object.fromEntries(METHODS.map((name) => [name, (...args) => invoke(`launcher:${name}`, args)]));

api.onState = (callback) => {
  if (typeof callback !== 'function') throw new TypeError('onState needs a function.');
  const listener = (_event, state) => callback(state);
  ipcRenderer.on('launcher:state', listener);
  return () => { ipcRenderer.removeListener('launcher:state', listener); };
};

// A held queue was let in ('turn') or is almost through ('near'): the launcher plays its sound.
api.onTurn = (callback) => {
  if (typeof callback !== 'function') throw new TypeError('onTurn needs a function.');
  const listener = (_event, id, kind) => callback(String(id), kind === 'near' ? 'near' : 'turn');
  ipcRenderer.on('launcher:turn', listener);
  return () => { ipcRenderer.removeListener('launcher:turn', listener); };
};

contextBridge.exposeInMainWorld('pokepings', api);

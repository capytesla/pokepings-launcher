'use strict';
const { contextBridge, ipcRenderer } = require('electron');

async function invoke(channel, ...args) {
  try {
    return await ipcRenderer.invoke(channel, ...args);
  } catch (error) {
    throw new Error(String(error?.message ?? error).replace(/^Error invoking remote method '[^']*': (?:\w*Error: )?/, ''));
  }
}

function subscribe(channel, callback, pass) {
  if (typeof callback !== 'function') throw new TypeError('A function is needed here.');
  const listener = (_event, value) => (pass ? callback(value) : callback());
  ipcRenderer.on(channel, listener);
  return () => { ipcRenderer.removeListener(channel, listener); };
}

contextBridge.exposeInMainWorld('browserUI', {
  getState: () => invoke('browser:getState'),
  command: (name, payload) => invoke('browser:command', name, payload),
  onState: (callback) => subscribe('browser:state', callback, true),
  onFocusAddress: (callback) => subscribe('browser:focus-address', callback, false),
});

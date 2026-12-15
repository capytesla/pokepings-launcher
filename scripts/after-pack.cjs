'use strict';
// The portable target always adds elevate.exe, an updater helper this app does not use, and
// electron-builder has no portable setting for it. The NSIS target has "packElevateHelper: false".
exports.default = async ({ targets }) => {
  for (const target of targets) if (target.name === 'portable') target.options.packElevateHelper = false;
};

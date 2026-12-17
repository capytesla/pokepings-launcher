'use strict';
const { execFileSync } = require('node:child_process');
const path = require('node:path');

exports.default = async ({ targets, electronPlatformName, appOutDir, packager }) => {
  // The portable target always adds elevate.exe, an updater helper this app does not use, and
  // electron-builder has no portable setting for it. The NSIS target has "packElevateHelper: false".
  for (const target of targets) if (target.name === 'portable') target.options.packElevateHelper = false;

  // Mac, until there is an Apple Developer ID: an ad hoc signature, without which Apple silicon refuses to run it.
  // electron-builder's own ad hoc signing asks for a timestamp, which only a real identity can have.
  if (electronPlatformName === 'darwin') {
    const app = path.join(appOutDir, `${packager.appInfo.productFilename}.app`);
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  }
};

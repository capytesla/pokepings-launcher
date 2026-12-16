# Changelog

Changes that matter to people using the app, newest first. Versions follow [Semantic Versioning](https://semver.org/).

Every release notes the Electron version it was built with, because that decides which Chromium security fixes it has.

## 1.2.0 - 2026-12-16

- **Automatic updates.** The installed app checks GitHub for a new version when it starts and every 4 hours, downloads it in the background, and installs it when you restart. A bar in the launcher says when one is ready, and your open browsers come back after the restart. The portable file tells you a new version is out and links to it. Turn it off in Settings; see [PRIVACY.md](PRIVACY.md#update-check) for what the check sends.
- **Tabs is now the default and recommended layout**, and comes first in the list. Your saved choice is kept if you already picked one.

## 1.1.0 - 2026-12-16

- New **Tabs** layout: all your browsers in one window, one tab each. Every tab keeps its own cookies and logins, shows which browser it is in that browser's colour, and comes back as a tab after a crash. A new tab opens in the same browser as the tab you opened it from.

## 1.0.0 - 2026-12-16

First public release.

- Open one link in 1 to 100 separate browsers.
- Each browser keeps its own cookies and logins between launches.
- Place windows stacked, in a grid or in a cascade, on the monitor you choose.
- Name, colour, pause, clear or remove each browser. Give a browser its own link.
- Reload, close, rearrange or send a link to all open browsers at once.
- Reopen your browsers after a crash or restart.
- Export and import your setup. Logins and cookies are never included.
- Works without internet. No telemetry, accounts or update checks.
- Installer and portable file for Windows 10 and 11, 64-bit. Not code-signed.
- Built with Electron 45.

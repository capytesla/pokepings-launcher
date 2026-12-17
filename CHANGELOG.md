# Changelog

Changes that matter to people using the app, newest first. Versions follow [Semantic Versioning](https://semver.org/).

Every release notes the Electron version it was built with, because that decides which Chromium security fixes it has.

## 1.4.1 - 2026-12-17

- Costco's "You're early!" page: browsers there are now held by themselves once you've solved the captcha, and a captcha you haven't solved is never taken for a place in line.

## 1.4.0 - 2026-12-17

- Captcha queue: choose how many browsers you want and they open a few at a time. Solve each captcha, and once a browser is in line it is kept alive in the background while the next one opens.
- Held queues show up as tiles with the waiting room's time, its progress bar (with a hot dog) and how long you have held them. The closest ones sort to the top.
- Click a held queue to open it in a full browser, exactly where it was. You can also copy its queue link or open it in your normal browser.
- A soft sound when a queue is almost through, and a chime plus a Windows notification when it lets you in.
- A Hold button on every tab, and closing a queue browser now puts it back into holding instead of losing it.
- Clear cookies: one click gives every browser a fresh start in the queue. Held queues keep theirs.
- The launcher gets out of the way while you solve captchas, and queues far back in line use less of your PC.

## 1.3.0 - 2026-12-16

- **Queue times on the tiles.** When a browser is in a Costco waiting room (costco.com, costco.ca or costco.co.uk), its tile shows the estimated time to enter, such as "20 minutes" or "more than an hour", or counts down to when the queue opens. The app only reads what the page shows. It never clicks, refreshes or changes your place in the queue.
- **Jump to a browser by number** in the Tabs layout. The window's top-left corner is now a box: type a number and press Enter. The arrows either side step one browser at a time and speed up the longer you hold them.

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

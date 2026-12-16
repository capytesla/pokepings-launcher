# Security

## Supported versions

Only the latest release gets fixes. There are no fixes for older versions.

| Version | Supported |
| --- | --- |
| Latest release | Yes |
| Anything older | No |

The installed app updates itself from GitHub releases (from version 1.2.0; it can be turned off in Settings). The built-in browser is Chromium, which gets security fixes often, and new releases bring a newer Chromium, so please keep updates on or install the latest release.

## Reporting a problem

Please do not open a public issue for a security problem.

Report it privately through GitHub:

1. Go to the [Security tab](https://github.com/capytesla/pokepings-launcher/security) of this repository.
2. Choose **Report a vulnerability**.
3. Describe the problem.

Or use this direct link: https://github.com/capytesla/pokepings-launcher/security/advisories/new

Please include:

- The app version and your Windows version.
- Whether you used the installer or the portable file.
- What you did, step by step, and what happened.
- What someone could do with it.

Do not include real passwords or cookies.

This project is run by a small team in their spare time. We will read every report and reply as soon as we can. We will tell you whether we can confirm the problem and when a fix is released. If you would like credit in the release notes, say so.

## What counts

Yes, please report:

- A website opened in a browser can read or change files, run programs, or reach the app's own controls.
- A website in one browser can read the cookies or data of another browser.
- The app makes a network request by itself, without a website being opened, other than the update check described in [PRIVACY.md](PRIVACY.md#update-check).
- An update could be swapped or tampered with on its way to the app.
- Something in the installer, the portable file or the release process that could let someone tamper with them.
- A release that ships a Chromium version with a known, serious, fixed bug.

Report elsewhere:

- A bug in Chromium or Electron themselves that is not yet fixed there. Report it to [Chromium](https://www.chromium.org/Home/chromium-security/reporting-security-bugs/) or [Electron](https://github.com/electron/electron/security/policy). You are welcome to tell us too.
- A problem on a website. Report it to that website.

Not a security problem in this app:

- The files are not code-signed and Windows SmartScreen warns. This is known and stated in the README.
- Someone who already has access to your Windows account can read the app's data folder. See [PRIVACY.md](PRIVACY.md).

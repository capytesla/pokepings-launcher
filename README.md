<p align="center"><img src="docs/banner.jpg" alt="PokePings" width="100%"></p>

# PokePings Launcher

PokePings Launcher is a Windows app that opens one link in as many separate browsers as you choose, each with its own saved logins.

![The PokePings Launcher window](docs/screenshot.png)

The browser is built in. You do not need Chrome or anything else installed.

PokePings Launcher is unofficial. It is not affiliated with or endorsed by Nintendo, The Pokémon Company or any retailer.

## Download

Get the latest version from the [Releases page](https://github.com/capytesla/pokepings-launcher/releases/latest). There are two files. Pick one.

| File | What it is |
| --- | --- |
| `PokePings-Launcher-Setup-<version>.exe` | Installer. Adds the app to the Start menu and desktop. Does not need an administrator. |
| `PokePings-Launcher-Portable-<version>.exe` | Single file. Runs without installing. Starts a little slower. |

The installer keeps your data in your Windows profile. The portable file keeps it in a `PokePings Launcher Data` folder next to itself, so you can carry it on a USB stick (see [Your data](#your-data)).

Needs Windows 10 or 11, 64-bit.

### Getting past the Windows warnings

The files are not code-signed yet, so Windows does not know who made them and may stop them the first time. Only do the steps below for a file you downloaded from the [Releases page](https://github.com/capytesla/pokepings-launcher/releases/latest). If you got it anywhere else, delete it.

**"Windows protected your PC" (SmartScreen)**

1. Click **More info**.
2. Click **Run anyway**.

This only lets this one file through. SmartScreen stays on for everything else, so there is no need to turn it off.

**"Smart App Control blocked an app" (Windows 11)**

Smart App Control has no **Run anyway** button. To use the app you have to turn it off:

1. Open **Windows Security** from the Start menu.
2. Go to **App & browser control**, then **Smart App Control settings**.
3. Choose **Off**.

Know before you do this:

- On some versions of Windows, Smart App Control cannot be turned back on without resetting Windows.
- It stays off for every app, not just this one. Windows Defender and SmartScreen keep protecting you.

A signed version is on the way. Once it is out, neither warning will appear and you will not need to change any setting.

### Check your download

Each release lists a SHA-256 checksum for both files, in `SHA256SUMS.txt`. A checksum is a fingerprint of a file. If yours matches, your download is the same file that was published.

1. Open the folder with the download.
2. Click the address bar of the folder, type `powershell` and press Enter.
3. Run this, with the real file name:

   ```powershell
   Get-FileHash .\PokePings-Launcher-Setup-1.0.0.exe -Algorithm SHA256
   ```

4. Compare the result with the line for that file in `SHA256SUMS.txt`. Capital and small letters do not matter.

If they differ, do not run the file. Download it again from the Releases page.

## How to use it

1. Open PokePings Launcher.
2. Type or paste the link you want to open.
3. Choose how many browsers you want, from 1 to 100.
4. Choose how to place the browsers. **Tabs** is the default and the one we recommend: all of them in one window, one tab each. Every tab is still a browser of its own, with its own logins, and shows its browser's name and colour, so you never have dozens of windows to manage. Stack, Grid and Cascade open a window per browser instead. If you have more than one monitor, choose which one.
5. Launch.

Each browser is its own separate browser. Sign in to a site in one and the others are not signed in. The app remembers each browser, so the next time you launch, each one is still signed in where you left it.

Other things you can do:

- Rename a browser and give it a colour, so you can tell them apart.
- Give one browser its own link, different from the rest.
- Pause a browser so it is skipped when you launch.
- Reload, close, rearrange or send a new link to all open browsers at once.
- Save links you use often.
- Clear the saved data of a browser, or remove the browser.
- In the Tabs layout, jump to a browser by its number: type it into the box in the window's top-left corner and press Enter, or use the arrows either side (hold one to go faster).
- See queue waits at a glance. When a browser is in a Costco waiting room, its tile in the launcher shows the site's estimated time to enter (such as "20 minutes" or "more than an hour"), or counts down to when the queue opens. The app only reads the text the page shows; it never clicks, refreshes or changes your place in the queue.
- Hold Costco queues with the captcha queue: browsers open a few at a time, you solve each captcha, and every browser that gets in line is kept alive in the background with its wait, progress and a sound when it lets you in. Click one to open it, exactly where it was.
- Export your setup to a file and import it on another PC. The file has your settings, saved links and the names, colours and links of your browsers. It never has logins or cookies.

If the app or your PC shuts down while browsers are open, the app offers to open them again the next time you start it. You can also set it to do this every time.

Closing the launcher window does not close your browsers.

## Your data

Everything is stored on your PC, in one folder. If you installed the app, it is:

```
%APPDATA%\PokePings Launcher
```

To open it, press Windows+R, paste that line and press Enter. If you use the portable file, it is the `PokePings Launcher Data` folder next to the file. The app can also open the folder for you.

To delete your data:

- **One browser:** clear its data in the app. This signs it out everywhere.
- **Everything:** close the app, then delete the folder above.
- **When uninstalling:** the uninstaller asks if you also want to delete your browsers and settings. If you used the portable file, delete its `PokePings Launcher Data` folder yourself.

[PRIVACY.md](PRIVACY.md) lists exactly what is in the folder.

## What "offline" means

The app itself works without internet. It has no account and no telemetry, and it does not send anything about you or your PC to PokePings or to anyone else.

The only thing it does online by itself is check GitHub for a new version, about every 4 hours. Turn that off in **Settings** if you want it fully offline. [PRIVACY.md](PRIVACY.md#update-check) explains exactly what the check sends.

The websites you open are a different matter. They still need an internet connection, and they see you the way they see any browser. That includes the default link, `https://poke-pings.com`, which you can change.

## Limits

- **Memory.** Every browser uses memory, roughly 220 MB each with one ordinary page open, and more on heavy pages. The app shows an estimate before you launch. Opening more browsers than your PC has memory for makes everything slow.
- **Some sign-ins are refused.** Some sites, such as Google, may refuse to let you sign in from a browser built into another app. This app does not try to get around that.
- **No protected video.** Video that uses DRM, as most paid streaming services do, does not play.
- **Windows only.** Windows 10 and 11, 64-bit. No Mac or Linux version.
- **Updates.** The installed app (from 1.2.0) updates itself: it downloads a new version in the background, shows a bar in the launcher, and installs it when you restart; your open browsers come back by themselves. The portable file tells you a new version is out and links to it. Versions before 1.2.0 cannot update themselves, so install 1.2.0 by hand once.
- **It is a plain browser.** All browsers use your normal internet connection and address. The app does not disguise them, does not use proxies, does not fill in forms or click for you, and does not get around queues or captchas.

Follow the rules of the sites you use, such as limits on accounts or sessions per customer.

## Build from source

You need Windows 10 or 11 (64-bit), [Node.js](https://nodejs.org/) 22 or newer and Git.

```powershell
git clone https://github.com/capytesla/pokepings-launcher.git
cd pokepings-launcher
npm ci
npm start
```

To make the installer and the portable file, then their checksums:

```powershell
npm run dist
```

The results are in `dist`. To run the tests, see [CONTRIBUTING.md](CONTRIBUTING.md). The design is described in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Help and reporting problems

- A bug or an idea: [open an issue](https://github.com/capytesla/pokepings-launcher/issues).
- A security problem: please report it privately. See [SECURITY.md](SECURITY.md).

## Licence

The code is under the [MIT License](LICENSE). Copyright 2026 PokePings.

The PokePings name, logo and banner are not covered by that licence. All rights in them are reserved. If you publish your own version of the app, give it a different name, logo and artwork.

The app includes Electron, Chromium and three fonts under their own licences. See [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Pokémon and other product, company and shop names belong to their owners.

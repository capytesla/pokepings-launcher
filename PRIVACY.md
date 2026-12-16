# Privacy

PokePings Launcher does not collect anything. It has no account, no telemetry, no crash reporting and no server. Nothing about you, your PC or what you open is sent to PokePings.

This page lists what the app stores on your PC, and what websites can see.

## What is stored, and where

Everything is in one folder on your PC:

```
%APPDATA%\PokePings Launcher
```

| What | File or folder | Contents |
| --- | --- | --- |
| Settings, links and browser list | `launcher.json` | The link to open, how many browsers, window layout, which monitor, the delay between browsers, whether to reopen browsers at start, whether to confirm before closing all, and your search engine. Your saved links (label and address). For each browser: its name, colour, its own link if it has one, whether it is paused, when it was created and when it was last opened. |
| Backup of the above | `launcher.bak.json` | The previous good copy of `launcher.json`. |
| Rescue copies | `launcher.damaged-<number>.json` | Only made if `launcher.json` could not be read. A copy of the unreadable file. |
| Open windows | `session.json` | Which browsers are open, the address of each tab, and where each window is on screen. Used to reopen them after a crash or restart. |
| Website data | `Partitions\pp-<browser id>`, one folder per browser | What websites save in that browser: cookies (this is what keeps you signed in), site storage and cached files. |
| Chromium's own files | Other files and folders in the same folder | Working files the built-in browser engine creates for itself, such as caches. |

The app has no password manager. It does not save passwords or payment cards you type. Sites keep you signed in with cookies, like in any browser.

The app keeps no list of the pages you have visited, apart from the open tabs in `session.json` and what websites themselves store.

### Who can read it

Cookies and saved sign-ins are encrypted with your Windows account, the same way Chrome and Edge protect theirs. A copy of the folder cannot be read on another PC or under another Windows account. Anyone who can use your Windows account while you are signed in can still use them, so if you share the PC, use separate Windows accounts. The rest of the data (your settings, links and browser names) is not encrypted. This also means the portable version's browsers stay signed in only on the PC and Windows account where you signed in.

## Export files

If you export your setup, the file contains your settings, your saved links, and the name, colour and link of each browser. It never contains cookies, logins or website data. It is saved where you choose and goes nowhere else.

## What websites can see

Apart from the update check below, the app does not go online by itself. The websites you open do, and each one sees what it would see from any browser: your internet address, the page you asked for, and the cookies it has set in that browser.

Three things are worth knowing:

- Sites can tell you are using PokePings Launcher. The browser identifies itself as Chrome with `PokePings/1.0` added.
- If you type words that are not an address into the address bar, they are sent to your chosen search engine as a search. The default is DuckDuckGo. You can choose Google or Bing instead.
- The default link is `https://poke-pings.com`. Opening it is an ordinary website visit. You can change the link.

Browsers are separate from each other: a site's cookies in one browser are not visible in another. They are not hidden from the site in other ways. All browsers use the same internet address and the same PC, and the app does not disguise them.

Each website has its own privacy policy for what it does with your visit.

## Deleting your data

- **One browser:** clear its data in the app. This removes its cookies, site storage and cache. Removing a browser from the app does the same.
- **Everything:** close the app and delete the folder `%APPDATA%\PokePings Launcher`.
- **When uninstalling:** the uninstaller asks whether to delete your browsers and settings too. If you say no, the folder stays. The portable file has no uninstaller, so delete the folder yourself.

## Changes

If a later version stores or sends anything else, this page and [CHANGELOG.md](CHANGELOG.md) will say so.

## Update check

Unless you turn it off, the app checks for a new version 15 seconds after it starts and then every 4 hours. It asks GitHub, where the releases are published, for the small file that describes the latest release (`latest.yml`). If there is a newer version, the installed app downloads it from GitHub, checks that it matches that file, and installs it the next time the app restarts. The portable file only tells you a new version is out.

GitHub sees what any download from GitHub shows: your internet address, that the request comes from PokePings Launcher, and the time. Nothing else is sent: no account, no ID, no list of browsers or websites. PokePings does not see these requests at all.

To turn it off: **Settings**, then **Check for updates automatically**. **Check for updates** in Settings still works by hand.

Questions: [open an issue](https://github.com/capytesla/pokepings-launcher/issues).

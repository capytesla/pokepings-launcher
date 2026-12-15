# PokePings Launcher: architecture and contract

One Windows desktop app. The user types a link, picks how many browsers, presses launch, and that many
separate browsers open on the link. "Browser" = a window of our own PokePings browser. Chromium ships inside
the app (Electron), so nothing else has to be installed or set up. Each browser belongs to a **profile** with its
own cookies, logins and storage that persist between launches.

Principles: works with no internet (the app itself makes no network requests, has no telemetry, accounts, CDN,
or auto-update); never loses the user's windows; zero runtime npm dependencies; plain CommonJS, HTML, CSS, JS, no bundler.
Not in scope: fingerprint spoofing, proxies, captcha or queue tricks, page automation.

## Processes and files (owner in brackets)

    src/main/index.js               [lead] app lifecycle, wires everything, builds State
    src/main/store.js               [data] settings, links, profiles on disk
    src/main/url.js                 [data] turns typed text into a URL
    src/main/browser/manager.js     [engine] BrowserManager
    src/main/browser/window.js      [engine] one browser window: UI view + tab views
    src/main/layout.js              [orchestration] pure window geometry
    src/main/launch.js              [orchestration] LaunchController
    src/main/session-keeper.js      [orchestration] crash-safe session snapshot
    src/main/security.js            [security] per-session rules, app-wide guards
    src/main/ipc.js                 [security] every ipcMain handler, sender + argument validation
    src/preload/launcher.js         [security] window.pokepings
    src/preload/browser.js          [security] window.browserUI
    src/main/internal-pages.js      [browser-ui] pokepings:// protocol handler
    src/renderer/browser/*          [browser-ui] tab strip + toolbar UI (index.html, browser.css, browser.js)
    src/renderer/pages/*            [browser-ui] newtab, error page
    src/renderer/launcher/*         [launcher-ui] index.html, launcher.css, launcher.js, views
    src/renderer/shared/*           [lead] tokens.css, fonts, img. Read only for everyone else
    electron-builder.yml, build/, scripts/, .github/workflows/   [packaging]
    README.md, LICENSE, PRIVACY.md, SECURITY.md, CONTRIBUTING.md, .github/ISSUE_TEMPLATE/   [docs]
    test/unit/<module>.test.js      owner of the module. test/e2e/*  [qa]

Only touch files you own. package.json: lead only; list what you need in your report.

## Data (store.js)

    Settings = { url: string, count: 1..100, layout: 'stack'|'grid'|'cascade', displayId: number|null (null = main monitor),
                 delayMs: 0..5000, restoreOnStart: boolean, confirmCloseAll: boolean, search: 'duckduckgo'|'google'|'bing' }
    defaults   { url:'https://poke-pings.com', count:5, layout:'stack', displayId:null, delayMs:300,
                 restoreOnStart:false, confirmCloseAll:true, search:'duckduckgo' }
    Link     = { id, label, url }                 default: one link, PokePings
    Profile  = { id, name, color, link: string|null (overrides settings.url), paused: boolean, createdAt, lastOpenedAt|null }
               id is [a-z0-9]{8,}; partition is `persist:pp-${id}`; color is one of exported PROFILE_COLORS (8 hexes)

    class Store extends EventEmitter {           // emits 'change'
      constructor(dir)                           // dir/launcher.json, atomic write (tmp + rename), keeps launcher.bak.json
      load()                                     // sync; corrupt file -> try backup -> defaults, never throws; bad fields are repaired singly
      settings / links / profiles                // getters returning deep copies
      updateSettings(patch) addLink({label,url}) removeLink(id)
      createProfiles(n) -> Profile[]             // "Browser 1", "Browser 2"... lowest free number; max 100 total
      updateProfile(id, {name?,color?,link?,paused?}) removeProfiles(ids) reorderProfiles(ids) touchProfiles(ids)
      ensureRunnable(n) -> Profile[]             // first n unpaused profiles in order, creating missing ones
      exportSetup() -> object   importSetup(object) // settings, links, profiles' names/colours/links. Never cookies. Import replaces settings+links, merges profiles
      flush()                                    // sync write now
    }
    Invalid input throws Error with a message fit to show to the user.

    url.js: resolveInput(text, search) -> { url } | throws   // address-bar rules: URL, bare domain, localhost:3000, IP, file path (C:\x.html -> file:), else search
            resolveLink(text) -> string | throws             // launch link: same but never searches; allows http, https, file only
            isWebUrl(url) -> boolean                         // http/https/file

## Engine (browser/manager.js)

    class BrowserManager extends EventEmitter {   // emits 'changed' (profileId), 'closed' (profileId)
      constructor({ store, prepareSession(session, profile), onOpenLauncher() })
      async open({ profile, tabs: [url...], activeTab = 0, bounds, maximized })   // resolves once the window is visible; already open -> focuses it and opens tabs in it
      isOpen(id) openIds() status(id) -> { status:'open'|'crashed', title, tabs, loading }
      focus(id) close(id) reload(id) navigate(id, url)  async closeAll()  reloadAll() navigateAll(url) focusAll()
      place(id, { x, y, width, height, maximized })
      updateProfile(profile)                      // name/colour changed
      snapshot() -> [{ profileId, tabs:[url], activeTab, bounds, maximized }]   // z-order/open order kept; pokepings://error shows its target url
      commandFor(webContents) -> window|null      // used by ipc to map a UI view to its window
    }
    A window is a BaseWindow (titleBarStyle 'hidden', titleBarOverlay height 40) with one WebContentsView for our UI
    (src/renderer/browser/index.html, top CHROME_HEIGHT = 84 px: 40 tab strip + 44 toolbar) and one WebContentsView per tab.
    Tab views: sandbox, contextIsolation, no node, NO preload, session = partition of the profile.
    BrowserState sent to UI on 'browser:state' = {
      profile:{id,name,color}, tabs:[{id,title,url,favicon,loading,audible,muted}], activeId,
      canGoBack, canGoForward, maximized, fullscreen, zoom, find:{open,matches,active} }
    window.command(name, payload): newTab{url?} closeTab{id} selectTab{id} moveTab{id,index} navigate{input} back forward reload stop
      home toggleMute{id} findOpen find{text,forward} findClose zoomIn zoomOut zoomReset openLauncher tabMenu{id} appMenu

## Launching (launch.js, layout.js, session-keeper.js)

    layout(kind, n, workArea) -> [{x,y,width,height,maximized}]   // pure; stack = all maximized; grid = no overlap, fills screen, min 480x360 then overlaps; cascade = stepped
    class LaunchController extends EventEmitter {  // emits 'change'
      constructor({ store, manager, screen })      // screen = electron.screen
      async launch({ url, count, layout, displayId })  // saves as settings, ensureRunnable, skips already-open profiles by navigating them, opens the rest delayMs apart, one failure never stops the others
      cancel()  openOne(profileId)  arrange(layout, displayId)  async restore(snapshot)
      state -> { active, done, total, failed, queued:[profileId], opening:[profileId] }
    }
    class SessionKeeper { constructor({ file, manager, store }) ; previous -> {count, at, windows}|null  // set when last run did not exit cleanly, or had open windows and restoreOnStart
      start() // snapshot to disk (atomic, debounced 1 s) on every manager change
      markClean() discardPrevious() }

## Launcher <-> main (window.pokepings, all return promises; failures reject with a user-ready message)

    getState() onState(cb)->unsubscribe
    launch({url,count,layout,displayId}) cancelLaunch()
    saveSettings(patch)
    addLink({label,url}) removeLink(id)
    createProfiles(n) updateProfile(id,patch) removeProfiles(ids) reorderProfiles(ids) clearProfileData(ids)
    openBrowser(id) focusBrowser(id) closeBrowser(id) reloadBrowser(id)
    closeAll() reloadAll() navigateAll(url) focusAll() arrange(layout, displayId)
    restoreSession() dismissSession()
    exportSetup() importSetup() openDataFolder() openExternal('website'|'source')     // dialogs in main; resolve {cancelled:true} when dismissed

    State = { version, settings, links, profiles, browsers:{[profileId]:{status:'queued'|'opening'|'open'|'crashed',title,tabs,loading}},
              launch:{active,done,total,failed}, recoverable:null|{count,at},
              displays:[{id,label,primary,width,height}], memory:{totalMB,freeMB,perBrowserMB} }
    main pushes the whole State on 'launcher:state', at most every 50 ms.

## Browser UI <-> main (window.browserUI)

    getState() onState(cb) command(name, payload)
    onFocusAddress(cb)   // main asks the UI to focus the address bar (Ctrl+L, new tab)

## Internal pages

    pokepings://newtab/  pokepings://error/?code=<net error>&url=<target>     registered per session by internal-pages.js:
    registerScheme()  // before app ready        handle(session, { getLinks })
    newtab fetches pokepings://newtab/data.json = {links}. Both pages work offline, strict CSP, escape everything.

## Exports

    store.js {Store, PROFILE_COLORS, DEFAULTS}  url.js {resolveInput, resolveLink, isWebUrl}  browser/manager.js {BrowserManager}
    layout.js {layout}  launch.js {LaunchController}  session-keeper.js {SessionKeeper}  internal-pages.js {registerScheme, handle}
    security.js { configureApp(app), prepareSession(session, {getWindow}) }     // also sets UA "... Chrome/x PokePings/1.0 Safari/.."
    ipc.js { registerIpc({ store, manager, launcher, keeper, getState, pushState, getLauncherWindow, dialog, shell, clearProfileData })   // dialog and shell are Electron's, injected for tests }

Data dir: app.getPath('userData'), overridden by env POKEPINGS_DATA_DIR (tests must always set it to a temp folder).

## Rules for everyone working on this

- Read src/main/index.js: it is the real caller of your module. If the contract is wrong or missing something, choose the smallest sensible answer, implement it, and say so in your report.
- A person is using this PC. Never stop, focus or touch programs you did not start (chrome.exe above all: kill only by a PID you started). Any window you open in a test: temp POKEPINGS_DATA_DIR, few windows, closed within seconds.
- No commits, no pushes, no npm installs, no network publishing. Scratch files go in the OS temp folder, not the repo.
- Copy in the UI: plain, short, sentence case. No emoji, no exclamation marks, no marketing lines.
- Comments only where the reason is not obvious.

# Contributing

Thanks for helping. This is a small project, so the rules are short.

## Before you start

- For a bug, open an issue with the steps to see it.
- For a new feature, open an issue first and wait for a reply before writing code. It saves you work if the answer is no.
- For a security problem, do not open an issue. See [SECURITY.md](SECURITY.md).

## What the project will not add

These are decisions, not gaps. Pull requests for them will be closed.

- Hiding or faking the browser's fingerprint.
- Proxies.
- Getting around captchas or queues.
- Automating pages: filling in forms, clicking, checking out.
- Telemetry, accounts, update checks or anything else that makes the app go online by itself.

## Set up

You need Windows 10 or 11 (64-bit), Node.js 22 or newer and Git.

```powershell
git clone https://github.com/OWNER_PLACEHOLDER/pokepings-launcher.git
cd pokepings-launcher
npm ci
```

Run the app with a throwaway data folder, so you do not touch the browsers and logins of your installed copy:

```powershell
$env:POKEPINGS_DATA_DIR = "$env:TEMP\pokepings-dev"
npm start
```

## Tests

```powershell
npm test           # unit tests, fast, no windows
npm run test:e2e   # starts the real app; windows open and close for a short time
```

Both must pass before you open a pull request. Add or change a test with every change in behaviour. Tests must set `POKEPINGS_DATA_DIR` to a temporary folder and must not need the internet.

## How the code is organised

Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) first. It says what each file does and how the parts talk to each other. If your change alters that, update the document in the same pull request.

House rules:

- No runtime npm dependencies. The app ships with none. Development tools need a good reason.
- Plain CommonJS, HTML, CSS and JavaScript. No bundler, no framework, no TypeScript build step.
- The app makes no network requests of its own. Fonts, images and pages are all inside the app.
- Web pages run sandboxed, with no Node.js and no preload script. Everything a window asks the main process to do goes through `src/main/ipc.js`, which checks who is asking and what they sent.
- Colours and fonts come from `src/renderer/shared/tokens.css`.
- Text in the app is plain and short, in sentence case. No emoji, no exclamation marks, no marketing lines.
- Comment only where the reason is not obvious.

## Pull requests

- One change per pull request. Keep it small.
- Say what changed and why, and how you tested it.
- Add a line to [CHANGELOG.md](CHANGELOG.md) if people using the app would notice the change.
- If the change alters what is stored or sent, update [PRIVACY.md](PRIVACY.md).

## Licence of your contribution

By opening a pull request you agree that your contribution is under the [MIT License](LICENSE), like the rest of the code, and that you have the right to give it.

Do not add code, fonts, images or other files from elsewhere unless their licence allows it. If you do add one, add it to [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) in the same pull request.

The PokePings name, logo and banner are not under the MIT License. Please do not change them, and do not use them for your own version of the app.

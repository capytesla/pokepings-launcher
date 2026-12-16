// Prints the GitHub release notes for a version, taken from CHANGELOG.md.
// Usage: node scripts/release-notes.mjs 1.2.0 [previous tag]
import { readFileSync } from 'node:fs';

const [version, previous] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('Give a version, like 1.2.0.');
const newer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };
const REPO = 'https://github.com/capytesla/pokepings-launcher';

const changelog = readFileSync(new URL('../CHANGELOG.md', import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const start = changelog.indexOf(`\n## ${version} `);
if (start < 0) throw new Error(`CHANGELOG.md has no section for ${version}.`);
const body = changelog.slice(changelog.indexOf('\n', start + 1) + 1);
const end = body.search(/\n## /);
// Links to files in the repository are relative in the changelog; on the release page they need the full address.
const changes = (end < 0 ? body : body.slice(0, end)).trim()
  .replace(/\]\((?!https?:|#)([^)]+)\)/g, `](${REPO}/blob/main/$1)`);

const notes = [
  "## What's new",
  '',
  changes,
  '',
  '## Download',
  '',
  `- **PokePings-Launcher-Setup-${version}.exe** installs the app${newer(version, '1.2.0') >= 0 ? ' and keeps it up to date by itself' : ''}.`,
  `- **PokePings-Launcher-Portable-${version}.exe** runs without installing.`,
  '',
  `The files are not code-signed yet, so Windows may warn the first time. See [Getting past the Windows warnings](${REPO}#getting-past-the-windows-warnings). SHA256SUMS.txt lists each file's checksum.`,
];
if (previous) notes.push('', `**Full changelog:** ${REPO}/compare/${previous}...v${version}`);
process.stdout.write(`${notes.join('\n')}\n`);

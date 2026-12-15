// Writes dist/SHA256SUMS.txt for the files people download.
// Check with:  certutil -hashfile <file> SHA256   or   sha256sum -c SHA256SUMS.txt
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.resolve(process.argv[2] ?? path.join(root, 'dist'));
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const wanted = [`PokePings-Launcher-Portable-${version}.exe`, `PokePings-Launcher-Setup-${version}.exe`];

const present = new Set(await readdir(dist));
const missing = wanted.filter((name) => !present.has(name));
if (missing.length) {
  console.error(`Missing in ${dist}: ${missing.join(', ')}`);
  process.exit(1);
}

let out = '';
for (const name of wanted) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path.join(dist, name))) hash.update(chunk);
  out += `${hash.digest('hex')}  ${name}\n`;
}
await writeFile(path.join(dist, 'SHA256SUMS.txt'), out);
process.stdout.write(out);

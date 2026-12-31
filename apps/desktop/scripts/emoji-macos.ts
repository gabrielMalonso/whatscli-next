/**
 * Checks on macOS that no emoji of the built app is drawn by Apple's font: `pnpm build`, and then
 *
 *   node scripts/emoji-macos.ts
 *
 * WebKit there chooses fonts in its own way, and there is no WebDriver for the app. So a web view
 * that no window shows opens the style sheet of `dist`, as the app does.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  changed,
  emoji,
  foreign,
  isKey,
  someEmoji,
} from '../e2e/support/emoji.ts';

const root = resolve(import.meta.dirname, '..');
const assets = join(root, 'dist/assets');
// The one that the app begins with has the fonts. What loads later has a sheet of its own.
const page = readFileSync(join(root, 'dist/index.html'), 'utf8');
const sheet = /<link[^>]* href="[^"]*\/([^"/]+\.css)"/.exec(page)?.[1];
if (!sheet) throw new Error('The built page has no style sheet.');

const inCode = emoji.filter((one) => !isKey(one));
const script = `
  const foreign = ${foreign};
  const changed = ${changed};
  await Promise.all(Array.from(document.fonts, (face) => face.load()));
  return JSON.stringify({
    fonts: Array.from(document.fonts, ({ family, status }) => family + ' ' + status),
    text: foreign(${JSON.stringify(emoji)}, '--font'),
    code: foreign(${JSON.stringify(inCode)}, '--font-code'),
    other: changed(${JSON.stringify(someEmoji)}),
  });`;
const folder = mkdtempSync(join(tmpdir(), 'emoji-'));
try {
  writeFileSync(join(folder, 'script.js'), script);
  const { stdout, stderr, status } = spawnSync(
    'xcrun',
    [
      'swift',
      join(root, 'scripts/web-view-macos.swift'),
      assets,
      sheet,
      join(folder, 'script.js'),
    ],
    { encoding: 'utf8', timeout: 180_000 },
  );
  if (status !== 0) throw new Error(`The web view did not answer.\n${stderr}`);
  const { fonts, text, code, other } = JSON.parse(stdout) as Record<
    string,
    string[]
  >;
  const missing = fonts!.filter((font) => !font.endsWith(' loaded'));
  if (fonts!.length !== 4 || missing.length)
    throw new Error(`Fonts: ${fonts!.join(', ')}`);
  const wrong = [...text!, ...code!];
  if (wrong.length)
    throw new Error(
      `${wrong.length} emoji are drawn by the system: ${wrong.slice(0, 50).join(' ')}`,
    );
  if (other!.length)
    throw new Error(`Not the same in bold or in italics: ${other!.join(' ')}`);
  process.stdout.write(`${emoji.length} emoji, all drawn by the app\n`);
} finally {
  rmSync(folder, { recursive: true, force: true });
}

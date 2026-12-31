/**
 * Keeps the interface light: fails when a built file kind is over its limit. Run after
 * `pnpm build`. A bigger limit is a decision, so say why in the pull request.
 */
import { readdirSync, statSync } from 'node:fs';

const limits = { '.js': 730_000, '.css': 155_000 };
/**
 * The letters load before anything is drawn, and the emoji just after. See `src/fonts/README.md`.
 */
const kinds = { ...limits, '.woff2': 45_000, '.ttf': 15_250_000 };
/** What counts apart, because the app starts without it. Vite adds a hash of eight. */
const apart = {
  // The content policy lets the page fetch no `.wasm`, so it is text. Only to record with it on.
  'noise filter': { name: /^assets[\\/]denoise-[\w-]{8}\.js$/, limit: 280_000 },
  // What opens over the app: photos, videos, files and texts. It comes just after the first chat.
  viewer: { name: /^assets[\\/]Viewer-[\w-]{8}\.js$/, limit: 24_000 },
  // The line of a newer version, and what the settings say of the app.
  updates: { name: /^assets[\\/]Updating-[\w-]{8}\.js$/, limit: 4_000 },
  // PDF.js: what draws, how it looks, what reads, and what a scanned page needs, which is text as the filter is.
  // The first three come with the first PDF that opens, and the last one only when it asks for it.
  'PDF pages': { name: /^assets[\\/]Pages-[\w-]{8}\.js$/, limit: 525_000 },
  'PDF styles': { name: /^assets[\\/]Pages-[\w-]{8}\.css$/, limit: 3_500 },
  'PDF worker': { name: /^assets[\\/]worker-[\w-]{8}\.js$/, limit: 1_270_000 },
  'PDF scans': { name: /^assets[\\/]kept-[\w-]{8}\.js$/, limit: 500_000 },
  // The days of a conversation, from the first click on a date.
  calendar: { name: /^assets[\\/]Calendar-[\w-]{8}\.js$/, limit: 7_000 },
  'calendar styles': {
    name: /^assets[\\/]Calendar-[\w-]{8}\.css$/,
    limit: 2_500,
  },
  // Names and words, from the first time that the person looks for an emoji.
  emoji: { name: /^assets[\\/]emoji-[\w-]{8}\.js$/, limit: 105_000 },
};

const sizes = Object.fromEntries(Object.keys(kinds).map((kind) => [kind, 0]));
const files = readdirSync('dist', { recursive: true });
for (const name of files) {
  if (Object.values(apart).some((one) => one.name.test(name))) continue;
  const kind = Object.keys(kinds).find((end) => name.endsWith(end));
  if (kind) sizes[kind] += statSync(`dist/${name}`).size;
}
for (const [kind, limit] of Object.entries(kinds)) {
  const size = sizes[kind];
  // Nothing measured means nothing was checked.
  const ok = size > 0 && size <= limit;
  process.stdout.write(
    `${kind} ${size} of ${limit} bytes${ok ? '' : ': over the limit or missing'}\n`,
  );
  if (!ok) process.exitCode = 1;
}

for (const [what, { name, limit }] of Object.entries(apart)) {
  const found = files.filter((file) => name.test(file));
  const size = found.reduce(
    (sum, file) => sum + statSync(`dist/${file}`).size,
    0,
  );
  const ok = found.length === 1 && size <= limit;
  process.stdout.write(
    `${what} ${size} of ${limit} bytes, in ${found.length} file(s)${ok ? '' : ': over the limit, or not exactly one'}\n`,
  );
  if (!ok) process.exitCode = 1;
}

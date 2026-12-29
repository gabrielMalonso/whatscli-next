/**
 * Keeps the interface light: fails when a built file kind is over its limit. Run after
 * `pnpm build`. A bigger limit is a decision, so say why in the pull request.
 */
import { readdirSync, statSync } from 'node:fs';

const limits = { '.js': 540_000, '.css': 100_000 };
/**
 * The letters load before anything is drawn, and the emoji just after. See `src/fonts/README.md`.
 */
const kinds = { ...limits, '.woff2': 45_000, '.ttf': 15_250_000 };
/**
 * The noise filter counts apart: the content policy lets the page fetch no `.wasm`, so it is text
 * in a file of its own, which loads only to record with the setting on. Vite ends the name with a
 * hash of eight characters.
 */
const filter = { name: /^assets[\\/]denoise-[\w-]{8}\.js$/, limit: 280_000 };

const sizes = Object.fromEntries(Object.keys(kinds).map((kind) => [kind, 0]));
const files = readdirSync('dist', { recursive: true });
const filters = files.filter((name) => filter.name.test(name));
for (const name of files) {
  if (filters.includes(name)) continue;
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

const size = filters.reduce(
  (sum, name) => sum + statSync(`dist/${name}`).size,
  0,
);
const ok = filters.length === 1 && size <= filter.limit;
process.stdout.write(
  `noise filter ${size} of ${filter.limit} bytes, in ${filters.length} file(s)${ok ? '' : ': over the limit, or not exactly one'}\n`,
);
if (!ok) process.exitCode = 1;

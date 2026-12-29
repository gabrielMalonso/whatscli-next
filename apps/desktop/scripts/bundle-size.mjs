/**
 * Keeps the interface light: fails when a built file kind is over its limit. Run after
 * `pnpm build`. A bigger limit is a decision, so say why in the pull request.
 */
import { readdirSync, statSync } from 'node:fs';

const limits = { '.js': 436_000, '.css': 62_000 };

const sizes = Object.fromEntries(Object.keys(limits).map((kind) => [kind, 0]));
for (const name of readdirSync('dist', { recursive: true })) {
  const kind = Object.keys(limits).find((end) => name.endsWith(end));
  if (kind) sizes[kind] += statSync(`dist/${name}`).size;
}
for (const [kind, limit] of Object.entries(limits)) {
  const size = sizes[kind];
  // Nothing measured means nothing was checked.
  const ok = size > 0 && size <= limit;
  process.stdout.write(
    `${kind} ${size} of ${limit} bytes${ok ? '' : ': over the limit or missing'}\n`,
  );
  if (!ok) process.exitCode = 1;
}

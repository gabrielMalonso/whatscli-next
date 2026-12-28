import { createHash } from 'node:crypto';
import {
  existsSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const marker = /\/\* @build-fingerprint \*\/ (?:null|"sha256:[a-f0-9]{64}")/g;

/** Compute the stamp without I/O, also used to compare an in-memory compiler emission. */
export function stampedJavaScript(files: ReadonlyMap<string, Buffer>): {
  fingerprint: string;
  runtime: Buffer;
} {
  const runtime = files.get('runtime.js')?.toString('utf8') ?? '';
  if ([...runtime.matchAll(marker)].length !== 1)
    throw new Error('Expected one runtime build fingerprint marker');
  const normalized = runtime.replace(marker, '/* @build-fingerprint */ null');
  const hash = createHash('sha256');
  // Length framing makes file boundaries unambiguous; no paths, times or Git state enter the hash.
  for (const [name, original] of [...files].sort(([a], [b]) =>
    a < b ? -1 : a > b ? 1 : 0,
  )) {
    const bytes = name === 'runtime.js' ? Buffer.from(normalized) : original;
    hash.update(JSON.stringify([name, bytes.length]) + '\n');
    hash.update(bytes);
  }
  const fingerprint = `sha256:${hash.digest('hex')}`;
  return {
    fingerprint,
    runtime: Buffer.from(
      normalized.replace(
        marker,
        `/* @build-fingerprint */ ${JSON.stringify(fingerprint)}`,
      ),
    ),
  };
}

/** Fingerprint emitted first-party JS, normalizing the embedded value to avoid self-reference. */
export function stampBuild(directory: string): string {
  const files = new Map(
    readdirSync(directory)
      .filter((name) => name.endsWith('.js'))
      .map((name) => [name, readFileSync(join(directory, name))]),
  );
  const stamped = stampedJavaScript(files);
  writeFileSync(join(directory, 'runtime.js'), stamped.runtime);
  return stamped.fingerprint;
}

/**
 * Removes compiled files whose source is gone, such as those of another branch: they would run as
 * tests and enter the fingerprint. It touches only the compiler's own kinds of file, in its own
 * directories, and nothing at all where the sources are missing, as in an installed copy.
 */
export function pruneBuild(root: string): string[] {
  if (!existsSync(join(root, 'src/runtime.ts'))) return [];
  const removed: string[] = [];
  const visit = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      // Neither is true for a link, which is left for verify-build to reject.
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile() && /\.js(\.map)?$/.test(entry.name)) {
        const name = relative(join(root, 'dist'), path);
        if (existsSync(join(root, name.replace(/\.js(\.map)?$/, '.ts'))))
          continue;
        unlinkSync(path);
        removed.push(name);
      }
    }
  };
  for (const entry of readdirSync(join(root, 'dist'), { withFileTypes: true }))
    if (entry.isDirectory() && ['src', 'scripts', 'test'].includes(entry.name))
      visit(join(root, 'dist', entry.name));
  return removed.sort();
}

if (import.meta.main) {
  const removed = pruneBuild(fileURLToPath(new URL('../../', import.meta.url)));
  if (removed.length)
    process.stdout.write(`Removed without a source: ${removed.join(', ')}\n`);
  const fingerprint = stampBuild(
    fileURLToPath(new URL('../src/', import.meta.url)),
  );
  process.stdout.write(`Build fingerprint: ${fingerprint}\n`);
}

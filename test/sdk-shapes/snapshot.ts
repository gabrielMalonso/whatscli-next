import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Fixture } from './fixtures.js';
import { shapeLines } from './shape.js';

/** The committed shapes, next to the TypeScript source (not in dist). */
export const SNAPSHOT_PATH = fileURLToPath(
  new URL('../../../test/sdk-shapes/snapshot.json', import.meta.url),
);

export type Entry = { input: string; shape: string[] };
export type Snapshot = Record<string, Entry>;

/** The observable shape of a fixture: every step, then values an SDK call returned. */
export function entryOf(fixture: Fixture): Entry {
  const shape = fixture.steps.flatMap((step, n) =>
    shapeLines(step.data, fixture.volatile, `[${n}] ${step.event}`),
  );
  if (fixture.returned)
    shape.push(...shapeLines(fixture.returned, fixture.volatile, 'returned'));
  return { input: fixture.input, shape };
}

export function snapshotOf(fixtures: Fixture[]): Snapshot {
  return Object.fromEntries(
    fixtures.map((fixture) => [fixture.name, entryOf(fixture)]),
  );
}

export function readSnapshot(): Snapshot {
  try {
    return JSON.parse(readFileSync(SNAPSHOT_PATH, 'utf8')) as Snapshot;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

export function writeSnapshot(snapshot: Snapshot): void {
  writeFileSync(SNAPSHOT_PATH, `${JSON.stringify(snapshot, null, 2)}\n`);
}

/** Lines only in the committed shape (-) or only in the generated one (+). */
export function shapeDiff(committed: string[], generated: string[]): string[] {
  const before = new Set(committed);
  const after = new Set(generated);
  return [
    ...committed.filter((line) => !after.has(line)).map((line) => `- ${line}`),
    ...generated.filter((line) => !before.has(line)).map((line) => `+ ${line}`),
  ];
}

/** Every difference between the committed and generated snapshots, by fixture. */
export function snapshotDiff(
  committed: Snapshot,
  generated: Snapshot,
): Record<string, string[]> {
  const diff: Record<string, string[]> = {};
  for (const name of new Set([
    ...Object.keys(committed),
    ...Object.keys(generated),
  ])) {
    const before = committed[name];
    const after = generated[name];
    if (!before) diff[name] = ['+ (new fixture)'];
    else if (!after) diff[name] = ['- (fixture removed)'];
    else {
      const lines = shapeDiff(before.shape, after.shape);
      if (before.input !== after.input) lines.unshift('~ input changed');
      // Same lines in another order is still a shape change.
      if (!lines.length && before.shape.join('\n') !== after.shape.join('\n'))
        lines.push('~ same lines, new order');
      if (lines.length) diff[name] = lines;
    }
  }
  return diff;
}

export const UPDATE_GUIDANCE =
  'The pinned SDK now produces a different shape. Run `pnpm sdk:shapes --update`, then review the diff of test/sdk-shapes/snapshot.json against every CLI branch on that field (docs/internals/baileys.md, "SDK shape fixtures") before committing it.';

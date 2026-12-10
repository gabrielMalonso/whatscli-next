import { relative } from 'node:path';
import { generateFixtures } from '../test/sdk-shapes/fixtures.js';
import {
  SNAPSHOT_PATH,
  UPDATE_GUIDANCE,
  readSnapshot,
  snapshotDiff,
  snapshotOf,
  writeSnapshot,
} from '../test/sdk-shapes/snapshot.js';

/**
 * Regenerates the SDK shape fixtures from the pinned SDK and compares them
 * with the committed snapshot. `--update` writes the snapshot instead of
 * failing. A JSON summary goes to stdout; the line diff goes to stderr.
 */
const args = process.argv.slice(2);
const unknown = args.filter((arg) => arg !== '--update');
if (unknown.length) {
  process.stderr.write(`Unknown argument: ${unknown.join(' ')}\n`);
  process.exit(2);
}
const update = args.includes('--update');
const generated = snapshotOf(await generateFixtures());
const diff = snapshotDiff(readSnapshot(), generated);
for (const [name, lines] of Object.entries(diff))
  process.stderr.write(`## ${name}\n${lines.join('\n')}\n`);
if (update && Object.keys(diff).length) writeSnapshot(generated);
process.stdout.write(
  `${JSON.stringify({
    fixtures: Object.keys(generated).length,
    changed: Object.keys(diff),
    snapshot: relative(process.cwd(), SNAPSHOT_PATH),
    written: update && Object.keys(diff).length > 0,
  })}\n`,
);
if (!update && Object.keys(diff).length) {
  process.stderr.write(`${UPDATE_GUIDANCE}\n`);
  process.exitCode = 1;
}
// Timers the SDK sockets scheduled may still be pending; do not wait for them.
process.exit();

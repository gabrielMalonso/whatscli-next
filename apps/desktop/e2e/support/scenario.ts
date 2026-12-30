import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, relative } from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { inPart } from './part.ts';
import { World } from './world.ts';

/** Kept out of commits. CI uploads it: everything in it is invented. */
const app = join(import.meta.dirname, '../..');
const results = join(
  app,
  '.tmp/e2e',
  // `pnpm e2e:ci` can run a test many times.
  process.env.WHATSCLI_E2E_ROUND ?? '',
);

/** The place of this file among the files of tests, which is the same on every machine. */
const file = readdirSync(join(app, 'e2e'))
  .filter((name) => name.endsWith('.test.ts'))
  .sort()
  .indexOf(basename(process.argv[1] ?? ''));
let scenarios = 0;

type Options = {
  /** The actions that this test does on purpose. Any other that reaches a runtime fails it. */
  actions?: readonly string[];
};

/**
 * One path of a person through the app, with a world of its own. It fails when an action that it
 * did not announce reaches a runtime.
 *
 * A failure is tried once more from the start. Passing then does not hide it: the test is
 * reported as unstable, and what the first failure left stays in `.tmp/e2e`.
 */
export function scenario(
  name: string,
  run: (world: World) => Promise<void>,
  { actions = [] }: Options = {},
): void {
  const skip =
    !inPart(process.env.WHATSCLI_E2E_PART, file, scenarios++) &&
    'on another machine';
  test(name, { skip }, async () => {
    const folder = join(results, name.replace(/[^\p{L}\d]+/gu, '-'));
    rmSync(folder, { recursive: true, force: true });
    const first = await attempt(1);
    if (!first) return;
    const second = await attempt(2);
    if (second) throw second.error;
    report(name, folder);

    async function attempt(count: number): Promise<{ error: unknown } | null> {
      const world = await World.start();
      let failure: { error: unknown } | null = null;
      let screen: Buffer | null = null;
      try {
        await run(world);
      } catch (error) {
        failure = { error };
        screen = await world.screenshot();
      }
      try {
        await world.close();
        // Only now can no other command come.
        for (const { name, actions: done } of world.accounts)
          assert.deepEqual(
            done.filter(({ command }) => !actions.includes(command)),
            [],
            `${name} got an action that nobody asked for`,
          );
      } catch (error) {
        failure ??= { error };
      }
      if (failure) {
        const kept = join(folder, String(count));
        mkdirSync(kept, { recursive: true });
        writeFileSync(
          join(kept, 'log.txt'),
          `${inspect(failure.error)}\n\n${world.log}`,
        );
        if (screen) writeFileSync(join(kept, 'screen.png'), screen);
      }
      return failure;
    }
  });
}

/** In the terminal, and in CI also on the pull request and in the summary of the run. */
function report(name: string, folder: string): void {
  const text = `Instável: "${name}" falhou e passou na segunda tentativa. A primeira falha está em ${relative(app, folder)}.`;
  const { GITHUB_ACTIONS, GITHUB_STEP_SUMMARY } = process.env;
  process.stdout.write(
    GITHUB_ACTIONS ? `\n::warning title=E2E instável::${text}\n` : `${text}\n`,
  );
  if (GITHUB_STEP_SUMMARY)
    appendFileSync(GITHUB_STEP_SUMMARY, `- ⚠️ ${text}\n`);
}

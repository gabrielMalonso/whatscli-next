import { spawn } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

/**
 * Runs the tests as CI does: with its number of processors, of files at a time, and its time zone.
 * The letters and the screen are the same in every run.
 *
 *   pnpm e2e:ci [--times N] [--hour H,H] [FILES...]
 *
 * At the end it says how many times each test failed, also those that passed on the second try.
 */
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    times: { type: 'string', default: '1' },
    /** The hour that it is for the app: one for each time, from the first again after the last. */
    hour: { type: 'string' },
  },
});
const folder = join(import.meta.dirname, '..');
const files = positionals.length
  ? positionals
  : readdirSync(folder).filter((name) => name.endsWith('.test.ts'));
const hours = values.hour?.split(',').map(Number);
const processors = 4;
const atOnce = 3;

/** A zone where it is this hour now. The names of these have the sign the other way around. */
function zoneAt(hour: number): string {
  const ahead = ((hour - new Date().getUTCHours() + 36) % 24) - 12;
  return `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}`;
}

/** Some of those that this process may use, and not always the same ones. */
function processorsToUse(): string {
  const status = readFileSync('/proc/self/status', 'utf8');
  const allowed = /^Cpus_allowed_list:\s*(.*)$/m
    .exec(status)![1]!
    .split(',')
    .flatMap((range) => {
      const [first, last = first] = range.split('-').map(Number);
      return Array.from({ length: last! - first! + 1 }, (_, at) => first! + at);
    });
  const start = process.pid % allowed.length;
  return [...allowed.slice(start), ...allowed.slice(0, start)]
    .slice(0, processors)
    .join();
}

const failures = new Map<string, { unstable: number; failed: number }>();
const count = (name: string, how: 'unstable' | 'failed'): void => {
  const sum = failures.get(name) ?? { unstable: 0, failed: 0 };
  sum[how]++;
  failures.set(name, sum);
};
const running = new Set<ChildProcess>();
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
  process.on(signal, () => {
    for (const child of running) child.kill('SIGTERM');
    process.exit(1);
  });
let runs = 0;
let broken = false;

function run(file: string, round: number, use: string): Promise<void> {
  const options: SpawnOptions = {
    cwd: folder,
    stdio: ['ignore', 'pipe', 'inherit'],
    env: {
      ...process.env,
      TZ: hours ? zoneAt(hours[round % hours.length]!) : 'UTC',
      WHATSCLI_E2E_ROUND: String(round + 1),
    },
  };
  const pinned = ['taskset', '-c', use, process.execPath] as const;
  const [first, ...rest] = [...pinned, '--test', '--test-reporter=tap', file];
  const child = spawn(first!, rest, options);
  running.add(child);
  let output = '';
  child.stdout!.on('data', (data) => (output += data));
  return new Promise((done, fail) => {
    child.on('error', fail);
    child.on('close', (code) => {
      running.delete(child);
      const failed = [...output.matchAll(/^not ok \d+ - (.*)$/gm)];
      for (const [, name] of failed) count(name!, 'failed');
      const unstable = [...output.matchAll(/Instável: "(.*?)" falhou.*/g)];
      for (const [line, name] of unstable) {
        count(name!, 'unstable');
        process.stdout.write(`${line}\n`);
      }
      runs += output.match(/^(not )?ok \d+ - /gm)?.length ?? 0;
      // A signal that ended it leaves no code.
      const passed = code === 0;
      if (!passed) {
        broken = true;
        process.stdout.write(output);
      }
      const sign = !passed ? '✖' : unstable.length ? '⚠' : '✔';
      process.stdout.write(`${sign} ${file} (${round + 1})\n`);
      done();
    });
  });
}

const use = processorsToUse();
const times = Array.from({ length: Number(values.times) }, (_, at) => at);
const waiting = times.flatMap((round) =>
  files.map((file) => ({ file, round })),
);
await Promise.all(
  Array.from({ length: atOnce }, async () => {
    for (let next = waiting.shift(); next; next = waiting.shift())
      await run(next.file, next.round, use);
  }),
);

process.stdout.write(`\n${runs} tests\n`);
for (const [name, { failed, unstable }] of failures)
  process.stdout.write(
    `  failed ${failed}, unstable ${unstable}, of ${times.length}: ${name}\n`,
  );
process.exitCode = broken ? 1 : 0;

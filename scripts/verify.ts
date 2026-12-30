import {
  execFileSync,
  spawn,
  spawnSync,
  type ChildProcess,
} from 'node:child_process';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * One command for every check this branch can break:
 *
 *   pnpm verify             what changed since origin/main, uncommitted files included
 *   pnpm verify --all       everything
 *   pnpm verify lint knip   only these steps
 *
 * CI asks `--areas BASE` which jobs a change needs, so both follow the same rules.
 * Steps of one lane run in order; lanes run side by side. Only failures print their output.
 */
export type Areas = {
  cli: boolean;
  tui: boolean;
  desktop: boolean;
  rust: boolean;
};

const desktopCopy =
  /^apps\/desktop\/(scripts\/cli-shapes\.mjs|crates\/fictional-server\/tests\/cli-shapes\.json)$/;
/** Used by every package: dependencies, compiler and lint settings, and the checks themselves. */
const shared =
  /^(package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig\.json|eslint.*|\.prettierrc\.json|\.github\/workflows\/ci\.yml|scripts\/(health|verify)\.ts)$/;

/** What a set of changed files can break. */
export function areas(files: readonly string[]): Areas {
  const code = files.filter((file) => !file.endsWith('.md'));
  const some = (pattern: RegExp) => code.some((file) => pattern.test(file));
  return {
    cli: code.some((file) => !file.startsWith('apps/')),
    // It compiles modules of src/, and the contract check runs on its build.
    tui:
      some(/^(apps\/tui|src|test\/fixtures)\//) ||
      some(shared) ||
      some(desktopCopy),
    desktop:
      some(/^apps\/desktop\//) ||
      some(/^(eslint\.shared\.mjs|\.github\/workflows\/desktop\.yml)$/),
    rust:
      some(/^apps\/desktop\/.*(\.rs|\.toml|\.lock|cli-shapes\.json)$/) ||
      some(/^\.github\/workflows\/desktop\.yml$/),
  };
}

type Step = { name: string; command: string; cwd?: string };
type Lane = { when: (areas: Areas) => boolean; steps: Step[] };
const always = () => true;
const single = (name: string, command: string): Lane => ({
  when: always,
  steps: [{ name, command }],
});

const lanes: Lane[] = [
  single('lint', 'pnpm lint'),
  single('format', 'pnpm format:check'),
  single('health', 'pnpm health'),
  single('knip', 'pnpm knip'),
  {
    when: ({ cli }) => cli,
    steps: [
      { name: 'test', command: 'pnpm test' },
      { name: 'tokens', command: 'pnpm health:tokens' },
      { name: 'build', command: 'pnpm verify:build' },
    ],
  },
  {
    when: ({ cli }) => cli,
    steps: [{ name: 'sdk', command: 'pnpm sdk:verify' }],
  },
  {
    when: ({ tui }) => tui,
    steps: [
      { name: 'tui:lint', command: 'pnpm lint', cwd: 'apps/tui' },
      { name: 'tui:format', command: 'pnpm format:check', cwd: 'apps/tui' },
      { name: 'tui:knip', command: 'pnpm knip', cwd: 'apps/tui' },
      { name: 'tui:test', command: 'pnpm test', cwd: 'apps/tui' },
      { name: 'contract', command: 'pnpm health:contract' },
    ],
  },
  {
    when: ({ desktop }) => desktop,
    steps: [
      { name: 'desktop:web', command: 'pnpm verify:web', cwd: 'apps/desktop' },
    ],
  },
  {
    when: ({ rust }) => rust,
    steps: [
      {
        name: 'desktop:rust',
        command:
          'cargo fmt --all --check && pnpm verify:bridge && pnpm verify:app',
        cwd: 'apps/desktop',
      },
    ],
  },
];

/** Steps that wait for their turn in the machine's queue (scripts/queue.ts). */
const heavy = ['test', 'tui:test', 'desktop:web', 'desktop:rust'];

const stepLimitMs = 15 * 60_000;
const running = new Set<ChildProcess>();
const stop = (child: ChildProcess, signal: NodeJS.Signals) => {
  try {
    // The whole group: pnpm does not pass a signal on to what it started.
    process.kill(-child.pid!, signal);
  } catch {
    child.kill(signal);
  }
};

function run({ command, cwd = '.' }: Step): Promise<string | undefined> {
  if (!existsSync(`${cwd}/node_modules`))
    return Promise.resolve(
      `Run \`pnpm --dir ${cwd} install --frozen-lockfile --ignore-scripts\` first\n`,
    );
  return new Promise((done) => {
    let output = '';
    const child = spawn(command, { cwd, shell: true, detached: true });
    running.add(child);
    const limit = setTimeout(() => {
      output += `\nStopped after ${stepLimitMs / 60_000} minutes\n`;
      stop(child, 'SIGTERM');
    }, stepLimitMs);
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => (output += String(chunk)));
    child.on('error', (error) => (output += error.message));
    child.on('close', (code) => {
      clearTimeout(limit);
      running.delete(child);
      done(code === 0 ? undefined : output || `Exit code ${code}\n`);
    });
  });
}

const git = (...args: string[]) =>
  execFileSync('git', args, { encoding: 'utf8' }).split('\n').filter(Boolean);

function changedSince(base: string): string[] {
  const [mergeBase] = git('merge-base', base, 'HEAD');
  return [
    ...git('diff', '--name-only', '--no-renames', mergeBase!),
    ...git('ls-files', '--others', '--exclude-standard'),
  ];
}

const everything: Areas = { cli: true, tui: true, desktop: true, rust: true };

async function main(args: string[]): Promise<void> {
  if (args[0] === '--areas') {
    let found = everything;
    try {
      found = areas(changedSince(args[1] ?? 'origin/main'));
    } catch {
      // A job that runs for nothing costs less than one that is left out in silence.
      process.stderr.write(
        `Cannot compare with "${args[1]}": every job runs\n`,
      );
    }
    for (const [name, value] of Object.entries(found))
      process.stdout.write(`${name}=${value}\n`);
    return;
  }
  const all = args.includes('--all');
  const names = args.filter((arg) => arg !== '--all');
  const known = lanes.flatMap(({ steps }) => steps.map(({ name }) => name));
  const unknown = names.filter((name) => !known.includes(name));
  if (unknown.length)
    throw new Error(
      `Unknown: ${unknown.join(', ')}. Steps: ${known.join(', ')}`,
    );
  let selected = everything;
  if (!all && !names.length)
    try {
      selected = areas(changedSince('origin/main'));
    } catch {
      process.stdout.write(
        'No origin/main to compare with: checking everything\n',
      );
    }
  const chosen = lanes
    .filter(({ when }) => when(selected))
    .map(({ steps }) =>
      steps.filter(({ name }) => !names.length || names.includes(name)),
    );
  if (
    !process.env.WHATSCLI_QUEUED &&
    chosen.flat().some(({ name }) => heavy.includes(name))
  ) {
    // Before any clock starts: waiting for a turn is not part of a time limit.
    const { status } = spawnSync(
      process.execPath,
      ['scripts/queue.ts', 'verify', 'node scripts/verify.ts', ...args],
      { stdio: 'inherit' },
    );
    process.exitCode = status ?? 1;
    return;
  }
  const failed: string[] = [];
  const started = performance.now();
  const seconds = (since: number) =>
    `${((performance.now() - since) / 1000).toFixed(1)}s`;
  await Promise.all(
    chosen.map(async (steps) => {
      for (const step of steps) {
        const since = performance.now();
        const output = await run(step);
        if (output !== undefined) failed.push(step.name);
        process.stdout.write(
          output === undefined
            ? `ok    ${step.name} ${seconds(since)}\n`
            : `\nFAIL  ${step.name} ${seconds(since)}: ${step.command}\n${output}\n`,
        );
      }
    }),
  );
  const skipped = known.filter(
    (name) => !chosen.flat().some((step) => step.name === name),
  );
  if (!names.length && skipped.length)
    process.stdout.write(`Not affected: ${skipped.join(', ')}\n`);
  process.stdout.write(
    failed.length
      ? `\nFailed in ${seconds(started)}: ${failed.join(', ')}\n`
      : `\nAll passed in ${seconds(started)}\n`,
  );
  if (failed.length) process.exitCode = 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
    process.on(signal, () => {
      for (const child of running) stop(child, signal);
      process.exitCode = 1;
    });
  await main(process.argv.slice(2));
}

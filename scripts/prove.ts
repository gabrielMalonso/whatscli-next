import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Proves that this branch's tests notice the problem it fixes: they run on the code of the
 * merge base, where at least one must fail, and on the branch, where all must pass.
 *
 *   pnpm prove [BASE]   BASE is origin/main unless given; covers test/, not apps/
 *
 * Exit code: 0 proven, 1 not proven, 2 the old code cannot run these tests at all.
 */
export type Results = Map<string, boolean>;

/** The top-level tests of a TAP report. Node reports a file that failed to load by its path. */
export function readTap(report: string): Results {
  const results: Results = new Map();
  for (const [, not, name] of report.matchAll(
    /^(not )?ok \d+ - (.*?)(?: # (?:SKIP|TODO).*)?$/gm,
  ))
    results.set(name!.replaceAll('\\#', '#'), !not);
  return results;
}

export type Verdict = {
  code: 0 | 1 | 2;
  message: string;
  tests: string[];
};

export function judge(before: Results, after: Results): Verdict {
  const isFile = (name: string) => name.endsWith('.test.js');
  const broken = [...after].filter(([, ok]) => !ok).map(([name]) => name);
  if (broken.length || !after.size)
    return {
      code: 1,
      message: 'Not proven: tests fail on this branch',
      tests: broken,
    };
  const failing = [...before].filter(([, ok]) => !ok).map(([name]) => name);
  const proof = failing.filter((name) => !isFile(name) && after.get(name));
  if (proof.length)
    return {
      code: 0,
      message: 'Proven: these fail on the old code and pass on this branch',
      tests: proof,
    };
  if (failing.length)
    return {
      code: 2,
      message:
        'Inconclusive: the old code cannot load these files, usually because they import something new',
      tests: failing,
    };
  return {
    code: 1,
    message: 'Not proven: every changed test also passes on the old code',
    tests: [],
  };
}

function runTests(root: string, files: string[]): Results {
  const { stdout, stderr } = spawnSync(
    process.execPath,
    [
      resolve('dist/scripts/run-tests.js'),
      '--test-reporter=tap',
      ...files.map((file) => `dist/${file.replace(/\.ts$/, '.js')}`),
    ],
    { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28 },
  );
  if (!stdout) process.stderr.write(stderr);
  return readTap(stdout);
}

function main(base = 'origin/main'): void {
  const git = (...args: string[]) =>
    execFileSync('git', args, { encoding: 'utf8' }).split('\n').filter(Boolean);
  const [mergeBase] = git('merge-base', base, 'HEAD');
  const files = [
    ...git('diff', '--name-only', mergeBase!, '--', 'test'),
    ...git('ls-files', '--others', '--exclude-standard', '--', 'test'),
  ].filter((file) => /^test\/[^/]+\.test\.ts$/.test(file) && existsSync(file));
  if (!files.length) {
    process.stdout.write(`No test in test/ changed since ${base}\n`);
    process.exitCode = 1;
    return;
  }
  const old = mkdtempSync(join(realpathSync(tmpdir()), 'prove-'));
  try {
    const archive = execFileSync('git', ['archive', mergeBase!], {
      maxBuffer: 1 << 30,
    });
    execFileSync('tar', ['-x', '-C', old], { input: archive });
    // The branch's tests and fixtures, over the old code.
    rmSync(join(old, 'test'), { recursive: true });
    cpSync('test', join(old, 'test'), { recursive: true });
    symlinkSync(resolve('node_modules'), join(old, 'node_modules'));
    mkdirSync(join(old, 'dist'));
    execFileSync('pnpm', ['-s', 'build'], { stdio: ['ignore', 2, 2] });
    // Tests of something new do not type-check there; the compiler still writes them.
    spawnSync('node_modules/.bin/tsc', ['-p', 'tsconfig.json'], { cwd: old });
    const verdict = judge(runTests(old, files), runTests('.', files));
    process.stdout.write(
      `${verdict.message}\n${verdict.tests.map((name) => `  ${name}\n`).join('')}`,
    );
    process.exitCode = verdict.code;
  } finally {
    rmSync(old, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href)
  main(process.argv[2]);

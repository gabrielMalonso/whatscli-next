import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { parse } from 'yaml';
import { temporary } from './helpers.js';

type Step = { id?: string; run?: string };

/** The step of ci.yml itself, over an invented repository, as GitHub runs it. */
test('CI looks at every commit of a push, and checks everything when it cannot compare', () => {
  const { jobs } = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
    jobs: { changes: { steps: Step[] } };
  };
  const step = jobs.changes.steps.find(({ id }) => id === 'areas')!;
  const root = temporary();
  try {
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-c', 'user.name=a', '-c', 'user.email=a@b', ...args],
        {
          cwd: root,
          encoding: 'utf8',
        },
      ).trim();
    const commit = (path: string): string => {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), path);
      git('add', '-A');
      git('commit', '-q', '-m', path);
      return git('rev-parse', 'HEAD');
    };
    const output = join(root, '.git/output');
    const jobsFor = (event: string, before = ''): string[] => {
      writeFileSync(output, '');
      execFileSync('bash', ['-e', '-c', step.run!], {
        cwd: root,
        stdio: ['ignore', 'ignore', 'pipe'],
        env: {
          PATH: process.env.PATH,
          GITHUB_EVENT_NAME: event,
          GITHUB_OUTPUT: output,
          BEFORE: before,
        },
      });
      return [
        ...readFileSync(output, 'utf8').matchAll(/^(cli|tui|desktop)=true$/gm),
      ].map(([, name]) => name!);
    };
    git('init', '-q');
    mkdirSync(join(root, 'scripts'));
    copyFileSync('scripts/verify.ts', join(root, 'scripts/verify.ts'));
    const first = commit('README.md');
    const cli = commit('src/store.ts');
    commit('apps/desktop/src/App.tsx');

    assert.deepEqual(jobsFor('push', cli), ['desktop'], 'one commit');
    assert.deepEqual(
      jobsFor('push', first),
      ['cli', 'tui', 'desktop'],
      'two commits',
    );
    for (const unknown of ['0'.repeat(40), 'f'.repeat(40), ''])
      assert.deepEqual(
        jobsFor('push', unknown),
        ['cli', 'tui', 'desktop'],
        unknown,
      );
    // A pull request also has a `before`, its last head, which says nothing of what it changes.
    assert.deepEqual(jobsFor('pull_request', first), ['desktop']);
    assert.deepEqual(jobsFor('workflow_dispatch'), ['cli', 'tui']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, join } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  bot,
  githubLandIo,
  requiredChecks,
  updateBranch,
} from '../scripts/baileys.js';
import { tempDir } from './helpers.js';

const botEmail = '41898282+github-actions[bot]@users.noreply.github.com';

/** Put a fake `gh` first on PATH: it runs `body` with `args` and never reaches GitHub. */
function fakeGh(t: TestContext, body: string): string {
  const bin = tempDir(t);
  writeFileSync(
    join(bin, 'gh'),
    `#!${process.execPath}\nconst args = process.argv.slice(2);\n${body}\n`,
  );
  chmodSync(join(bin, 'gh'), 0o700);
  return `${bin}${delimiter}${process.env.PATH}`;
}

/** The real publish step in a fictional checkout whose origin is a local bare repository. */
function sandbox(t: TestContext) {
  const root = tempDir(t);
  const origin = tempDir(t);
  const gh = tempDir(t);
  const prs = (value: unknown) =>
    writeFileSync(join(gh, 'prs.json'), JSON.stringify(value));
  prs([]);
  // Commits are looked up in the local origin, mapping the bot's email to its login as GitHub does.
  const PATH = fakeGh(
    t,
    `const { execFileSync } = require('node:child_process');
const { appendFileSync, readFileSync } = require('node:fs');
const path = args.at(-1);
if (args[0] === 'api' && path.includes('/commits/')) {
  const [author, committer] = execFileSync('git', ['-C', ${JSON.stringify(origin)}, 'show', '-s', '--format=%ae%n%ce', path.split('/').at(-1)], { encoding: 'utf8' }).trim().split('\\n')
    .map((email) => ({ login: email === ${JSON.stringify(botEmail)} ? ${JSON.stringify(bot)} : 'someone' }));
  console.log(JSON.stringify({ author, committer }));
} else if (args[0] === 'api') {
  if (!path.endsWith('/pulls?state=open&head=gabrielMalonso:${updateBranch}')) process.exit(1);
  console.log(readFileSync(${JSON.stringify(join(gh, 'prs.json'))}, 'utf8'));
} else appendFileSync(${JSON.stringify(join(gh, 'log'))}, args.slice(0, 3).join(' ') + '\\n');`,
  );
  const env = {
    PATH,
    HOME: root,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GITHUB_ACTIONS: 'true',
    GITHUB_REPOSITORY: 'gabrielMalonso/whatscli-next',
  };
  const git = (...args: string[]) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  const as = (name: string, email: string) => {
    git('config', 'user.name', name);
    git('config', 'user.email', email);
  };
  git('init', '-q', '--bare', origin);
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', origin);
  writeFileSync(join(root, '.gitignore'), '.tmp/\n');
  for (const path of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'])
    copyFileSync(path, join(root, path));
  copyFileSync('baileys.json', join(root, 'baileys.json'));
  mkdirSync(join(root, 'scripts'));
  copyFileSync('scripts/baileys.ts', join(root, 'scripts/baileys.ts'));
  as('Ana', 'ana@example.invalid');
  git('add', '.');
  git('commit', '-q', '-m', 'main');

  const input = join(root, '.tmp/proposal');
  mkdirSync(input, { recursive: true });
  for (const path of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml'])
    copyFileSync(path, join(input, path));
  const propose = (digit: string) => {
    const text = readFileSync('baileys.json', 'utf8');
    const { sourceCommit, tarball } = JSON.parse(text) as Record<
      string,
      string
    >;
    const next = text
      .replaceAll(sourceCommit!, digit.repeat(40))
      .replaceAll(sourceCommit!.slice(0, 12), digit.repeat(12));
    writeFileSync(join(input, 'baileys.json'), next);
    const pkg = readFileSync('package.json', 'utf8');
    writeFileSync(
      join(input, 'package.json'),
      pkg.replace(tarball!, tarball!.replace(sourceCommit!, digit.repeat(40))),
    );
  };
  const publish = () => {
    git('checkout', '-q', '-f', 'main');
    return spawnSync(
      process.execPath,
      ['scripts/baileys.ts', 'publish', input],
      { cwd: root, encoding: 'utf8', env, timeout: 15000 },
    );
  };
  const tip = () => git('ls-remote', 'origin', updateBranch).split(/\s/)[0];
  const calls = () => readFileSync(join(gh, 'log'), 'utf8').trim().split('\n');
  return { root, git, as, propose, publish, tip, prs, calls };
}

test('publish rebuilds its own branch but keeps one a person amended', (t) => {
  const { root, git, as, propose, publish, tip } = sandbox(t);
  propose('1');
  const created = publish();
  assert.equal(created.status, 0, created.stderr);
  const first = tip();
  assert.ok(first);

  propose('2');
  const rebuilt = publish();
  assert.equal(rebuilt.status, 0, rebuilt.stderr);
  assert.notEqual(tip(), first);

  git('checkout', '-q', updateBranch);
  as('Ana', 'ana@example.invalid');
  writeFileSync(join(root, 'scripts/fix.txt'), 'fictional fix by Ana\n');
  git('add', '.');
  git('commit', '-q', '--amend', '--no-edit');
  git('push', '-q', '--force', 'origin', updateBranch);
  assert.equal(git('show', '-s', '--format=%ae', updateBranch), botEmail);
  const amended = tip();

  propose('3');
  const refused = publish();
  assert.match(refused.stderr, /Preserve the human-edited dependency branch/);
  assert.equal(refused.status, 1);
  assert.equal(tip(), amended);
});

test('publish edits its own open PR and refuses one a person opened or a second one', (t) => {
  const { propose, publish, tip, prs, calls } = sandbox(t);
  const pull = (number: number, login: string) => ({
    number,
    title: 'Fictional update',
    html_url: `https://github.example/pull/${number}`,
    user: { login },
    head: {
      sha: 'c'.repeat(40),
      repo: { full_name: 'gabrielMalonso/whatscli-next' },
    },
    base: { ref: 'main' },
  });
  propose('1');
  for (const open of [[pull(7, 'someone')], [pull(7, bot), pull(8, bot)]]) {
    prs(open);
    const refused = publish();
    assert.match(refused.stderr, /Expected a bot-owned dependency PR/);
    assert.equal(refused.status, 1);
    assert.equal(tip(), '');
  }
  prs([pull(7, bot)]);
  const updated = publish();
  assert.equal(updated.status, 0, updated.stderr);
  assert.ok(tip());
  assert.deepEqual(calls().slice(-2), ['pr edit 7', 'workflow run ci.yml']);
});

test('the newest dispatched CI run of the exact head decides, whatever the listing order', (t) => {
  const head = 'c'.repeat(40);
  const run = (
    id: number,
    hour: number,
    conclusion: string,
    head_sha = head,
  ) => ({
    id,
    head_sha,
    conclusion,
    status: 'completed',
    html_url: `https://github.example/runs/${id}`,
    created_at: `2026-01-01T0${hour}:00:00Z`,
  });
  const passed = requiredChecks.map((name) => ({
    name,
    conclusion: 'success',
    html_url: name,
  }));
  const previousPath = process.env.PATH;
  t.after(() => (process.env.PATH = previousPath));
  const select = (...workflow_runs: unknown[]) => {
    process.env.PATH = fakeGh(
      t,
      `console.log(JSON.stringify(args.at(-1).includes('/jobs') ? { jobs: ${JSON.stringify(passed)} } : { workflow_runs: ${JSON.stringify(workflow_runs)} }));`,
    );
    const result = githubLandIo().ciRun(head);
    process.env.PATH = previousPath;
    return result && [result.status, result.url.split('/').at(-1)];
  };
  const other = run(9, 9, 'success', 'd'.repeat(40));
  assert.deepEqual(select(run(1, 1, 'success'), run(2, 2, 'failure'), other), [
    'failure',
    '2',
  ]);
  assert.deepEqual(select(other, run(1, 1, 'failure'), run(2, 2, 'success')), [
    'success',
    '2',
  ]);
  assert.equal(select(other), undefined);
});

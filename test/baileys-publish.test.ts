import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import {
  sdkRelease,
  sdkRepository,
  type SdkRelease,
} from '../scripts/baileys.js';
import {
  bot,
  githubLandIo,
  requiredChecks,
  updateBranch,
} from '../scripts/baileys-land.js';
import { tempDir } from './helpers.js';

const botEmail = '41898282+github-actions[bot]@users.noreply.github.com';

/** Put a fake `gh` (or `name`) first on PATH: it runs `body` with `args` and never reaches the network. */
function fakeGh(t: TestContext, body: string, name = 'gh'): string {
  const bin = tempDir(t);
  writeFileSync(
    join(bin, name),
    `#!${process.execPath}\nconst args = process.argv.slice(2);\n${body}\n`,
  );
  chmodSync(join(bin, name), 0o700);
  return `${bin}${delimiter}${process.env.PATH}`;
}

const sha512 = (text: string) =>
  `sha512-${createHash('sha512').update(text).digest('base64')}`;

function release(sourceCommit: string): SdkRelease {
  const tag = `sdk-${sourceCommit}`;
  return sdkRelease({
    repository: sdkRepository,
    sourceCommit,
    upstreamVersion: '7.0.0',
    upstreamCommit: 'b'.repeat(40),
    version: `7.0.0-gabriel.${sourceCommit.slice(0, 12)}`,
    tag,
    integrity: sha512(sourceCommit),
    tarball: `https://github.com/${sdkRepository}/releases/download/${tag}/baileys.tgz`,
  });
}

/** Fictional manifests that pin `sdk`: the checkout's own may point at an unpublished SDK file. */
function writeManifests(root: string, sdk: SdkRelease): void {
  const { tarball, integrity } = sdk;
  const files = {
    'baileys.json': JSON.stringify(sdk, null, 2) + '\n',
    'package.json':
      JSON.stringify(
        {
          name: 'fictional-cli',
          type: 'module',
          dependencies: { baileys: tarball },
        },
        null,
        2,
      ) + '\n',
    'pnpm-lock.yaml': `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      baileys:
        specifier: ${tarball}
        version: ${tarball}

packages:

  baileys@${tarball}:
    resolution: {integrity: ${integrity}, tarball: ${tarball}}
`,
    'pnpm-workspace.yaml': 'packages:\n  - .\n',
  };
  for (const [path, text] of Object.entries(files))
    writeFileSync(join(root, path), text);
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
  writeManifests(root, release('a'.repeat(40)));
  mkdirSync(join(root, 'scripts'));
  for (const script of ['baileys.ts', 'baileys-land.ts'])
    copyFileSync(`scripts/${script}`, join(root, 'scripts', script));
  as('Ana', 'ana@example.invalid');
  git('add', '.');
  git('commit', '-q', '-m', 'main');

  const input = join(root, '.tmp/proposal');
  mkdirSync(input, { recursive: true });
  const propose = (digit: string) =>
    writeManifests(input, release(digit.repeat(40)));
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

test('update pins the newest release, stops when it is current and refuses configured patches', (t) => {
  const root = tempDir(t);
  mkdirSync(join(root, 'scripts'));
  for (const script of ['baileys.ts', 'baileys-land.ts'])
    copyFileSync(`scripts/${script}`, join(root, 'scripts', script));
  symlinkSync(resolve('node_modules'), join(root, 'node_modules'));
  const current = release('a'.repeat(40));
  writeManifests(root, current);
  const next = {
    ...release('e'.repeat(40)),
    integrity: sha512('fictional'),
  };
  const { repository, sourceCommit, upstreamVersion, upstreamCommit, version } =
    next;
  const installed = {
    name: 'baileys',
    version,
    baileysFork: { repository, sourceCommit, upstreamVersion, upstreamCommit },
  };
  // Every download is fictional, and so is what `pnpm install` writes.
  const update = (latest: SdkRelease, patches = '') => {
    writeFileSync(
      join(root, 'fetch.mjs'),
      `const release = ${JSON.stringify(latest)};
globalThis.fetch = async (url) => new Response(
  url.includes('/releases?') ? JSON.stringify([{ draft: false, prerelease: false, tag_name: release.tag }])
  : url.includes('/commits?') ? JSON.stringify([{ sha: release.sourceCommit }])
  : url.endsWith('/sdk-release.json') ? JSON.stringify(release)
  : 'fictional');`,
    );
    const PATH = fakeGh(
      t,
      `const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
if (args[0] === 'config') console.log(args[1] === 'get' ? ${JSON.stringify(patches)} : '');
else {
  const lock = readFileSync('pnpm-lock.yaml', 'utf8');
  writeFileSync('pnpm-lock.yaml', lock.replaceAll(${JSON.stringify(current.tarball)}, ${JSON.stringify(next.tarball)}).replace(${JSON.stringify(`integrity: ${current.integrity}, `)}, ''));
  mkdirSync('node_modules/baileys', { recursive: true });
  writeFileSync('node_modules/baileys/package.json', ${JSON.stringify(JSON.stringify(installed))});
}`,
      'pnpm',
    );
    return spawnSync(
      process.execPath,
      ['--import', './fetch.mjs', 'scripts/baileys.ts', 'update'],
      { cwd: root, encoding: 'utf8', env: { PATH }, timeout: 15000 },
    );
  };
  const pinned = () => readFileSync(join(root, 'baileys.json'), 'utf8');
  const before = pinned();

  const same = update(current);
  assert.equal(same.status, 0, same.stderr);
  assert.match(same.stdout, /is already current/);
  const tampered = update({ ...current, integrity: next.integrity });
  assert.equal(tampered.status, 1);
  assert.match(tampered.stderr, /changed provenance or integrity/);
  for (const name of ['pino@9.14.0', 'baileys@7.0.0']) {
    const refused = update(next, JSON.stringify({ [name]: 'fix.patch' }));
    assert.equal(refused.status, 1, name);
    assert.match(refused.stderr, /dependency patches/);
  }
  assert.equal(pinned(), before);

  const updated = update(next);
  assert.equal(updated.status, 0, updated.stderr);
  assert.deepEqual(JSON.parse(pinned()), next);
  assert.match(readFileSync(join(root, 'package.json'), 'utf8'), /sdk-e{40}/);
  for (const path of [
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'baileys.json',
  ])
    assert.deepEqual(
      readFileSync(join(root, '.tmp/baileys-update', path)),
      readFileSync(join(root, path)),
    );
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

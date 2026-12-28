import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { parse } from 'yaml';
import {
  attentionTitle,
  bot,
  ciResult,
  dryRunLand,
  land,
  requiredChecks,
  type CiRun,
  type Comparison,
  type Issue,
  type LandIo,
  type UpdatePull,
} from '../scripts/baileys-land.js';

const head = 'c'.repeat(40);
const pull: UpdatePull = {
  number: 7,
  title: 'chore(deps): consume owned Baileys 7.2.0-gabriel.aaaaaaaaaaaa',
  url: 'https://github.example/pull/7',
  author: bot,
  head,
  headRepository: 'gabrielMalonso/whatscli-next',
  base: 'main',
};
const clean: Comparison = {
  behindBy: 0,
  commits: [{ sha: head, author: bot, committer: bot }],
  files: ['baileys.json', 'package.json', 'pnpm-lock.yaml'].map((path) => ({
    path,
    status: 'modified',
  })),
};
const green: CiRun = {
  status: 'success',
  conclusion: 'success',
  url: 'https://github.example/runs/1',
  checks: requiredChecks.map((name) => ({
    name,
    url: `https://github.example/jobs/${name}`,
  })),
};

type Scenario = {
  prs?: UpdatePull[];
  comparison?: Comparison;
  runs?: Record<string, CiRun>;
  issues?: Issue[];
};

function fake(scenario: Scenario = {}) {
  const calls: string[] = [];
  const issues = [...(scenario.issues ?? [])];
  const io: LandIo = {
    pullRequests: () => scenario.prs ?? [pull],
    compare: (sha) => {
      calls.push(`compare ${sha}`);
      return scenario.comparison ?? clean;
    },
    ciRun: (sha) => (scenario.runs ?? { [head]: green })[sha],
    reportChecks: (sha, checks) =>
      calls.push(`status ${sha} ${checks.map((c) => c.name).join(',')}`),
    merge: (number, sha) => calls.push(`merge #${number} ${sha}`),
    issues: () => issues,
    openIssue: (title, body) => {
      calls.push(`open ${title}`);
      issues.push({ number: 99, title, body, author: bot });
    },
    editIssue: (number, body) => {
      calls.push(`edit #${number}`);
      const issue = issues.find((i) => i.number === number);
      if (issue) issue.body = body;
    },
    closeIssue: (number) => calls.push(`close #${number}`),
  };
  return { io, calls };
}

const writes = (calls: string[]) =>
  calls.filter((call) => !call.startsWith('compare'));

test('a green bot PR is merged at its exact head after reporting required checks', () => {
  const { io, calls } = fake();
  assert.match(land(io), /^Merged/);
  assert.deepEqual(writes(calls), [
    `status ${head} ${requiredChecks.join(',')}`,
    `merge #7 ${head}`,
  ]);
});

test('a merge closes the attention issue left by an earlier failure', () => {
  const { io, calls } = fake({
    issues: [
      { number: 4, title: attentionTitle, body: 'mine', author: 'someone' },
      { number: 5, title: attentionTitle, body: 'red', author: bot },
    ],
  });
  land(io);
  assert.deepEqual(writes(calls).slice(-1), ['close #5']);
});

test('no PR, pending CI or no CI on the head waits without writing', () => {
  for (const scenario of [
    { prs: [] },
    { runs: { [head]: { ...green, status: 'pending' as const, checks: [] } } },
    { runs: {} },
  ]) {
    const { io, calls } = fake(scenario);
    land(io);
    assert.deepEqual(writes(calls), []);
  }
});

test('red CI leaves the PR open and opens one attention issue', () => {
  const red: CiRun = {
    status: 'failure',
    conclusion: 'failure',
    url: 'https://github.example/runs/2',
    checks: [],
  };
  const { io, calls } = fake({ runs: { [head]: red } });
  assert.match(land(io), /Not merging/);
  assert.deepEqual(writes(calls), [`open ${attentionTitle}`]);
});

test('the attention issue is edited, never duplicated, across runs', () => {
  const red: CiRun = {
    status: 'failure',
    conclusion: 'failure',
    url: 'https://github.example/runs/2',
    checks: [],
  };
  const first = fake({ runs: { [head]: red } });
  land(first.io);
  const issues = first.io.issues();
  const again = fake({ runs: { [head]: red }, issues });
  land(again.io);
  assert.deepEqual(writes(again.calls), []);
  const other = fake({
    runs: { [head]: { ...red, url: 'https://github.example/runs/3' } },
    issues,
  });
  land(other.io);
  assert.deepEqual(writes(other.calls), ['edit #99']);
  assert.equal(issues.length, 1);
});

test('out-of-date, conflicting, foreign or wider PRs are never merged', () => {
  const human = { sha: 'e'.repeat(40), author: 'someone', committer: bot };
  const cases: [Scenario, RegExp][] = [
    [{ comparison: { ...clean, behindBy: 2 } }, /behind main/],
    [
      { comparison: { ...clean, commits: [...clean.commits, human] } },
      /not made by/,
    ],
    [
      {
        comparison: {
          ...clean,
          commits: [{ ...clean.commits[0]!, committer: 'web-flow' }],
        },
      },
      /not made by/,
    ],
    [
      {
        comparison: {
          ...clean,
          files: [...clean.files, { path: 'src/cli.ts', status: 'modified' }],
        },
      },
      /outside the SDK pin/,
    ],
    [
      {
        comparison: {
          ...clean,
          files: [{ path: 'package.json', status: 'removed' }],
        },
      },
      /outside the SDK pin/,
    ],
    [{ comparison: { ...clean, commits: [] } }, /no commits/],
    [{ prs: [{ ...pull, author: 'someone' }] }, /opened by someone/],
    [
      { prs: [{ ...pull, headRepository: 'fork/whatscli-next' }] },
      /must merge/,
    ],
    [{ prs: [{ ...pull, base: 'release' }] }, /must merge/],
  ];
  for (const [scenario, reason] of cases) {
    const { io, calls } = fake(scenario);
    assert.match(land(io), reason);
    assert.deepEqual(writes(calls), [`open ${attentionTitle}`]);
  }
});

test('a PR behind main is told to be closed when no update run will rebuild it', () => {
  const { io } = fake({ comparison: { ...clean, behindBy: 1 } });
  assert.match(
    land(io),
    /rebuilds it on main, unless main already pins the newest SDK release\. In that case close the PR/,
  );
});

test('more than one open update PR is refused', () => {
  const { io } = fake({ prs: [pull, { ...pull, number: 8 }] });
  assert.throws(() => land(io), /at most one/);
});

test('a dispatched run is green only when every required job passed', () => {
  const run = { status: 'completed', conclusion: 'success', html_url: 'u' };
  const jobs = requiredChecks.map((name) => ({
    name,
    conclusion: 'success',
    html_url: name,
  }));
  assert.equal(ciResult(run, jobs).status, 'success');
  assert.equal(
    ciResult({ ...run, status: 'in_progress' }, []).status,
    'pending',
  );
  assert.equal(
    ciResult({ ...run, conclusion: 'failure' }, jobs).status,
    'failure',
  );
  assert.equal(ciResult(run, jobs.slice(1)).status, 'failure');
  assert.equal(
    ciResult(run, [{ ...jobs[0], conclusion: 'skipped' }, jobs[1]]).status,
    'failure',
  );
});

test('a dry run reads real state but changes nothing', () => {
  const { io, calls } = fake();
  const log: string[] = [];
  assert.match(land(dryRunLand(io, (line) => log.push(line))), /^Merged/);
  assert.deepEqual(writes(calls), []);
  assert.equal(log.length, 2);
});

test('automation only touches GitHub: hosted runners, trusted main, no deploy', () => {
  const workflows = readdirSync('.github/workflows').map((name) =>
    parse(readFileSync(`.github/workflows/${name}`, 'utf8')),
  );
  for (const workflow of workflows)
    for (const job of Object.values(
      workflow.jobs as Record<
        string,
        { 'runs-on': string; steps: unknown; uses?: string }
      >,
    )) {
      // A called workflow is one of these files, so this loop reads its jobs too.
      if (job.uses) {
        assert.match(job.uses, /^\.\/\.github\/workflows\/[\w-]+\.yml$/);
        continue;
      }
      // A GitHub-hosted runner cannot reach the machine running the daemons.
      assert.match(String(job['runs-on']), /^(ubuntu|macos)-\d/);
      for (const step of job.steps as { run?: string }[])
        assert.doesNotMatch(
          step.run ?? '',
          /systemctl|ssh |\.local\/share|whatscli (start|stop)|install-build/,
        );
    }
  const update = parse(
    readFileSync('.github/workflows/update-baileys.yml', 'utf8'),
  );
  const job = update.jobs.land;
  assert.deepEqual(job.permissions, {
    contents: 'write',
    'pull-requests': 'write',
    issues: 'write',
    actions: 'read',
    statuses: 'write',
  });
  assert.deepEqual(
    job.steps.map((step: { run?: string }) => step.run).filter(Boolean),
    ['node scripts/baileys.ts land'],
  );
  assert.equal(job.steps[0].with.ref, 'main');
  assert.deepEqual(update.on.workflow_run.branches, [
    'automation/baileys-update',
  ]);
});

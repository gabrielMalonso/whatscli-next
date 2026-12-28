import { spawnSync } from 'node:child_process';

/**
 * Merges the SDK update PR that the bot opened, or records why not. `baileys.ts land` runs it.
 * It decides on GitHub's own data and never touches the pinned files.
 */
export const cliRepository = 'gabrielMalonso/whatscli-next';
export const manifestPath = 'baileys.json';

export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a JSON object');
  return value as Record<string, unknown>;
}

/** The one branch (and pull request) the update automation owns. */
export const updateBranch = 'automation/baileys-update';
export const bot = 'github-actions[bot]';
/** CI jobs that must pass before `land` merges; branch protection requires no others. */
export const requiredChecks = [
  'Owned Baileys package',
  'Lint, format, types, tests and build',
  'All checks',
];
/** The only files an SDK update PR may change. */
export const pinFiles = [manifestPath, 'package.json', 'pnpm-lock.yaml'];
export const attentionTitle = 'Owned Baileys update needs attention';

export type UpdatePull = {
  number: number;
  title: string;
  url: string;
  author: string;
  head: string;
  headRepository: string;
  base: string;
};
export type Comparison = {
  behindBy: number;
  commits: { sha: string; author: string; committer: string }[];
  files: { path: string; status: string }[];
};
export type Check = { name: string; url: string };
export type CiRun = {
  status: 'pending' | 'success' | 'failure';
  conclusion: string;
  url: string;
  checks: Check[];
};
export type Issue = {
  number: number;
  title: string;
  body: string;
  author: string;
};

/** Everything `land` reads or changes on GitHub, injected so decisions are testable offline. It never touches a machine. */
export interface LandIo {
  pullRequests(): UpdatePull[];
  compare(head: string): Comparison;
  ciRun(sha: string): CiRun | undefined;
  reportChecks(sha: string, checks: Check[]): void;
  merge(number: number, sha: string, title: string): void;
  issues(): Issue[];
  openIssue(title: string, body: string): void;
  editIssue(number: number, body: string): void;
  closeIssue(number: number, comment: string): void;
}

/** A dispatched CI run counts as green only when every required job in it passed. */
export function ciResult(run: Record<string, unknown>, jobs: unknown): CiRun {
  const conclusion = String(run.conclusion ?? '');
  const url = String(run.html_url);
  if (run.status !== 'completed')
    return { status: 'pending', conclusion, url, checks: [] };
  if (conclusion !== 'success' || !Array.isArray(jobs))
    return { status: 'failure', conclusion, url, checks: [] };
  const checks: Check[] = [];
  for (const name of requiredChecks) {
    const job = jobs.map(record).find((item) => item.name === name);
    if (!job || job.conclusion !== 'success')
      return {
        status: 'failure',
        conclusion: `${name}: ${String(job?.conclusion ?? 'missing')}`,
        url,
        checks: [],
      };
    checks.push({ name, url: String(job.html_url) });
  }
  return { status: 'success', conclusion, url, checks };
}

/** Why a bot PR must not be merged as is, or undefined when its shape is acceptable. */
export function landBlocker(
  pr: UpdatePull,
  comparison: Comparison,
): string | undefined {
  if (pr.author !== bot)
    return `PR #${pr.number} was opened by ${pr.author}, not ${bot}.`;
  if (pr.headRepository !== cliRepository || pr.base !== 'main')
    return `PR #${pr.number} must merge ${cliRepository}:${updateBranch} into main.`;
  if (!comparison.commits.length)
    return `PR #${pr.number} has no commits ahead of main.`;
  const foreign = comparison.commits.filter(
    (c) => c.author !== bot || c.committer !== bot,
  );
  if (foreign.length)
    return `\`${updateBranch}\` has commits not made by ${bot}: ${foreign.map((c) => c.sha.slice(0, 12)).join(', ')}.`;
  const files = comparison.files.filter(
    (f) => !pinFiles.includes(f.path) || f.status !== 'modified',
  );
  if (files.length)
    return `PR #${pr.number} changes files outside the SDK pin: ${files.map((f) => `\`${f.path}\` (${f.status})`).join(', ')}.`;
  if (comparison.behindBy > 0)
    return `PR #${pr.number} is ${comparison.behindBy} commit(s) behind main (out of date or conflicting); the next daily update run rebuilds it on main, unless main already pins the newest SDK release. In that case close the PR and this issue by hand.`;
  return undefined;
}

function runUrl(): string {
  const {
    GITHUB_SERVER_URL: server,
    GITHUB_REPOSITORY: repo,
    GITHUB_RUN_ID: id,
  } = process.env;
  return server && repo && id
    ? `${server}/${repo}/actions/runs/${id}`
    : 'a local run';
}

/**
 * One idempotent step: squash-merge the bot's SDK update PR once required CI passed on its exact head.
 * Anything else leaves the PR open and records why in one attention issue, edited instead of duplicated.
 * Only GitHub state changes; nothing is deployed, installed or restarted.
 */
export function land(io: LandIo): string {
  const prs = io.pullRequests();
  if (prs.length > 1)
    throw new Error(`Expected at most one open PR on ${updateBranch}`);
  const pr = prs[0];
  if (!pr) return 'No open SDK update PR; nothing to merge.';
  const attention = () =>
    io
      .issues()
      .find((issue) => issue.title === attentionTitle && issue.author === bot);
  const block = (reason: string): string => {
    const body = [
      `The automated merge of ${pr.url} stopped at head \`${pr.head}\`.`,
      '',
      `**Reason:** ${reason}`,
      '',
      `Last checked by ${runUrl()}. Nothing was merged or deployed. Fix or close the PR; the next daily update run proposes a fresh one and this issue closes after a successful automated merge.`,
    ].join('\n');
    const issue = attention();
    if (!issue) io.openIssue(attentionTitle, body);
    else if (issue.body !== body) io.editIssue(issue.number, body);
    return `Not merging ${pr.url}: ${reason}`;
  };
  const shape = landBlocker(pr, io.compare(pr.head));
  if (shape) return block(shape);
  const run = io.ciRun(pr.head);
  if (!run) return `No dispatched CI run for ${pr.head} yet; waiting.`;
  if (run.status === 'pending')
    return `CI is still running for ${pr.head}: ${run.url}`;
  if (run.status === 'failure')
    return block(`Required CI ended with \`${run.conclusion}\`: ${run.url}`);
  // Checks from a dispatched run do not satisfy branch protection, so the verified job results are reported as statuses.
  io.reportChecks(pr.head, run.checks);
  io.merge(pr.number, pr.head, pr.title);
  const issue = attention();
  if (issue)
    io.closeIssue(
      issue.number,
      `Merged ${pr.url} (${pr.head}) after ${run.url}.`,
    );
  return `Merged ${pr.url} (${pr.head}) after ${run.url}.`;
}

export function api(method: string, path: string, body?: unknown): unknown {
  const args = ['api', '--method', method, path];
  process.stderr.write(`> gh ${args.join(' ')}\n`);
  const result = spawnSync(
    'gh',
    body === undefined ? args : [...args, '--input', '-'],
    {
      encoding: 'utf8',
      input: body === undefined ? undefined : JSON.stringify(body),
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`gh api ${method} ${path} failed: ${result.stderr.trim()}`);
  return result.stdout.trim() ? JSON.parse(result.stdout) : undefined;
}

export function login(value: unknown): string {
  return value && typeof value === 'object'
    ? String(record(value).login)
    : '(unknown)';
}

/** The real I/O: GitHub REST calls through `gh api` only. */
export function githubLandIo(): LandIo {
  const repo = `repos/${cliRepository}`;
  return {
    pullRequests() {
      const prs = api(
        'GET',
        `${repo}/pulls?state=open&head=${cliRepository.split('/')[0]}:${updateBranch}`,
      );
      if (!Array.isArray(prs)) throw new Error('Expected the PR list');
      return prs.map(record).map((data) => {
        const head = record(data.head);
        return {
          number: Number(data.number),
          title: String(data.title),
          url: String(data.html_url),
          author: login(data.user),
          head: String(head.sha),
          headRepository: String(record(head.repo).full_name),
          base: String(record(data.base).ref),
        };
      });
    },
    compare(head) {
      const data = record(api('GET', `${repo}/compare/main...${head}`));
      if (!Array.isArray(data.commits) || !Array.isArray(data.files))
        throw new Error('Expected a comparison with commits and files');
      return {
        behindBy: Number(data.behind_by),
        commits: data.commits.map(record).map((c) => ({
          sha: String(c.sha),
          author: login(c.author),
          committer: login(c.committer),
        })),
        files: data.files.map(record).map((f) => ({
          path: String(f.filename),
          status: String(f.status),
        })),
      };
    },
    ciRun(sha) {
      // Only dispatched runs: pull_request runs never start for PRs opened with the workflow token.
      const data = record(
        api(
          'GET',
          `${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&event=workflow_dispatch&per_page=20`,
        ),
      );
      const runs = (data.workflow_runs as unknown[])
        .map(record)
        .filter((run) => run.head_sha === sha);
      runs.sort(
        (a, b) =>
          Date.parse(String(b.created_at)) - Date.parse(String(a.created_at)),
      );
      const run = runs[0];
      if (!run) return undefined;
      const jobs =
        run.status === 'completed' && run.conclusion === 'success'
          ? record(
              api(
                'GET',
                `${repo}/actions/runs/${String(run.id)}/jobs?per_page=100`,
              ),
            ).jobs
          : [];
      return ciResult(run, jobs);
    },
    reportChecks(sha, checks) {
      for (const check of checks)
        api('POST', `${repo}/statuses/${sha}`, {
          state: 'success',
          context: check.name,
          target_url: check.url,
          description: 'Passed in the CI run dispatched for this commit',
        });
    },
    merge(number, sha, title) {
      api('PUT', `${repo}/pulls/${number}/merge`, {
        merge_method: 'squash',
        sha,
        commit_title: `${title} (#${number})`,
      });
    },
    issues() {
      const items = api('GET', `${repo}/issues?state=open&per_page=100`);
      if (!Array.isArray(items)) throw new Error('Expected the issue list');
      return items
        .map(record)
        .filter((item) => !item.pull_request)
        .map((item) => ({
          number: Number(item.number),
          title: String(item.title),
          body: String(item.body ?? ''),
          author: login(item.user),
        }));
    },
    openIssue(title, body) {
      api('POST', `${repo}/issues`, { title, body });
    },
    editIssue(number, body) {
      api('PATCH', `${repo}/issues/${number}`, { body });
    },
    closeIssue(number, comment) {
      api('POST', `${repo}/issues/${number}/comments`, { body: comment });
      api('PATCH', `${repo}/issues/${number}`, {
        state: 'closed',
        state_reason: 'completed',
      });
    },
  };
}

/** Reads real state and only reports the changes it would make. */
export function dryRunLand(io: LandIo, log: (line: string) => void): LandIo {
  const skip =
    (name: string) =>
    (...args: unknown[]): void =>
      log(
        `[dry run] would ${name} ${args.map((arg) => (typeof arg === 'string' ? arg.split('\n')[0] : JSON.stringify(arg))).join(' | ')}`,
      );
  return {
    ...io,
    reportChecks: skip('report required checks on'),
    merge: skip('squash-merge PR'),
    openIssue: skip('open issue'),
    editIssue: skip('edit issue'),
    closeIssue: skip('close issue'),
  };
}

import {
  issueOrigin,
  MESSAGE_SCOPED_ISSUES,
  RECENT_ISSUE_WINDOW_MS,
} from './health.js';
import type {
  DiagnosticScope,
  IssueOrigin,
  Recovery,
  RecoveryClock,
} from './health.js';
import type { Store } from './store.js';

type Source = {
  store: Pick<
    Store,
    'get' | 'set' | 'event' | 'transaction' | 'diagnosticJournal'
  >;
  clock: Pick<RecoveryClock, 'now'>;
  /** Ends the process: the issue could not be saved. */
  fatal: () => never;
  /** Read at each call: it decides whether two of the codes are active, and their origin. */
  connection: () => {
    recovery: Pick<Recovery, 'state'>;
    interventionOrigin: IssueOrigin;
    offlineSyncStalled: boolean;
    stallOrigin: IssueOrigin;
  };
};

/** The issues this account ever had, and which are active: `status` and its diagnostics. */
export function issueHistory({ store, clock, fatal, connection }: Source) {
  // `issues` keeps every code ever recorded; `issue-log` adds timing from its build onward.
  const issues = new Set(store.get<string[]>('probe', 'issues') ?? []);
  const issueLog = readIssueLog(store.get<unknown>('probe', 'issue-log'));
  // The `diagnostic` journal holds every occurrence since the first build: it supplies
  // the first time and total of codes recorded before the issue log kept timing, and
  // the occurrences inside the recent window.
  const journal = store.diagnosticJournal(clock.now() - RECENT_ISSUE_WINDOW_MS);
  for (const code of issues) {
    const logged = issueLog.get(code);
    const total = journal.totals.get(code);
    if (!total || (logged && logged.firstAt !== null)) continue;
    const lastAt = Math.max(total.lastAt, logged?.lastAt ?? 0);
    issueLog.set(code, {
      count: Math.max(total.count, logged?.count ?? 0),
      firstAt: Math.min(total.firstAt, lastAt),
      lastAt,
    });
  }
  const recentIssues = journal.recent;
  // Codes observed by this runtime process; nothing here is ever cleared by elapsed time.
  const sessionIssues = new Set<string>();
  /**
   * `bestEffort` is for diagnostic-only observations: a persistence failure must not end the
   * runtime. `scope` is a fixed label for where a message-level diagnostic happened.
   */
  const issue = (
    name: string,
    bestEffort = false,
    scope?: DiagnosticScope,
  ): void => {
    const now = clock.now();
    const previous = issueLog.get(name);
    issueLog.set(
      name,
      previous
        ? { ...previous, count: previous.count + 1, lastAt: now }
        : // Without a journal entry, a code recorded before timing has an unknown first time and total.
          { count: 1, firstAt: issues.has(name) ? null : now, lastAt: now },
    );
    issues.add(name);
    sessionIssues.add(name);
    recentIssues.push({ code: name, at: now, scope: scope ?? null });
    try {
      store.transaction(() => {
        store.set('probe', 'issues', [...issues]);
        store.set('probe', 'issue-log', Object.fromEntries(issueLog));
        store.event(
          'diagnostic',
          { issue: name, ...(scope ? { scope } : {}) },
          now,
        );
      });
    } catch {
      if (!bestEffort) fatal();
    }
  };
  /**
   * Occurrences in the last 24 hours. Message-scoped codes split them by where they happened;
   * `unknown` counts occurrences recorded without a scope (before scopes were kept, or with no chat).
   */
  const recentIssue = (code: string) => {
    const since = clock.now() - RECENT_ISSUE_WINDOW_MS;
    while (recentIssues.length > 0 && recentIssues[0]!.at < since)
      recentIssues.shift();
    const window = recentIssues.filter(
      (entry) => entry.code === code && entry.at >= since,
    );
    if (!MESSAGE_SCOPED_ISSUES.has(code)) return { count: window.length };
    const scoped = (scope: string | null) =>
      window.filter((entry) => entry.scope === scope).length;
    const conversations = scoped('conversation');
    const status = scoped('status');
    const other = scoped('other');
    return {
      count: window.length,
      conversations,
      status,
      other,
      unknown: window.length - conversations - status - other,
    };
  };
  /** Conservative: active means current state or an observation by this process, never inferred recovery. */
  const issueActive = (code: string): boolean =>
    code === 'connection-stopped-review-required'
      ? connection().recovery.state === 'intervention-required'
      : code === 'offline-sync-stalled'
        ? connection().offlineSyncStalled
        : sessionIssues.has(code);
  const issueDetail = (code: string) => {
    const logged = issueLog.get(code);
    return {
      code,
      // The review-required stop takes the origin of what stopped the connection.
      origin:
        code === 'connection-stopped-review-required'
          ? connection().interventionOrigin
          : code === 'offline-sync-stalled'
            ? connection().stallOrigin
            : issueOrigin(code),
      count: logged?.count ?? null,
      firstAt: logged?.firstAt ?? null,
      lastAt: logged?.lastAt ?? null,
      last24h: recentIssue(code),
    };
  };
  return { issues, issue, issueActive, issueDetail };
}

type IssueRecord = { count: number; firstAt: number | null; lastAt: number };

/** Malformed or unfamiliar entries are treated as untimed history rather than guessed. */
function readIssueLog(value: unknown): Map<string, IssueRecord> {
  const log = new Map<string, IssueRecord>();
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return log;
  const time = (value: unknown): value is number =>
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  for (const [code, entry] of Object.entries(value)) {
    if (entry === null || typeof entry !== 'object') continue;
    const { count, firstAt, lastAt } = entry as Record<string, unknown>;
    if (
      typeof count === 'number' &&
      Number.isSafeInteger(count) &&
      count > 0 &&
      time(lastAt) &&
      (firstAt === null || (time(firstAt) && firstAt <= lastAt))
    )
      log.set(code, { count, firstAt, lastAt });
  }
  return log;
}

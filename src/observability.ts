import { createHmac, randomBytes } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { CommandError, ERROR_CODES } from './errors.js';
import {
  checkAncestors,
  checkPrivatePath,
  createPrivateFile,
  ensurePrivateDirectory,
  isMissing,
} from './private-paths.js';

export const OBS_LIMITS = {
  days: 5,
  bytes: 8 * 1024 * 1024,
  files: 32,
  segments: 31,
  segment: 256 * 1024,
  line: 4096,
  sampleMs: 60_000,
} as const;

const ACTIONS = new Set([
  'start',
  'status',
  'stop',
  'backup',
  'pair',
  'pair-qr',
  'pair-code',
  'unlink',
  'relink',
  'chats',
  'chat',
  'resolve',
  'contact',
  'contacts',
  'messages',
  'messages-since',
  'message-days',
  'incoming',
  'search',
  'calls',
  'call-start',
  'call-answer',
  'call-reject',
  'call-hangup',
  'call-mute',
  'call-audio',
  'starred',
  'pinned-messages',
  'profile-pictures',
  'stickers',
  'send',
  'send-file',
  'send-media',
  'send-sticker',
  'forward',
  'send-contact',
  'react',
  'delete',
  'edit',
  'pin',
  'star',
  'favorite-sticker',
  'pin-message',
  'download',
  'media',
  'archive',
  'unarchive',
  'read',
  'unread',
  'mark-read',
  'request',
  'events',
  'group',
  'saved-contact',
  'save-contact',
  'reconnect',
  'resync',
  'drop-connection',
  'observability',
  'help',
  'unknown',
]);

const CODES = new Set<string>(['OK', ...ERROR_CODES]);

const ORIGINS = new Set(['cli', 'rpc', 'daemon', 'runtime', 'probe'] as const);
type ObsOrigin = 'cli' | 'rpc' | 'daemon' | 'runtime' | 'probe';
type ObsCategory =
  | 'command'
  | 'transport'
  | 'parser'
  | 'execution'
  | 'lifecycle'
  | 'diagnostic'
  | 'process';

const ALLOWED_FIELDS = new Set([
  'action',
  'operation',
  'correlation',
  'parent',
  'key',
  'query',
  'resource',
  'message',
  'destination',
  'participant',
  'fromMe',
  'attempt',
  'acceptance',
  'delivery',
  'read',
  'errorObserved',
  'invoked',
  'replay',
  'durationMs',
  'waitedMs',
  'requestBytes',
  'responseBytes',
  'stdoutBytes',
  'ok',
  'code',
  'connection',
  'recovery',
  'build',
  'coverage',
  'appState',
  'label',
  'issue',
  'count',
  'empty',
  'limit',
  'offset',
  'after',
  'value',
  'unread',
  'archived',
  'quoted',
  'rssBytes',
  'heapUsedBytes',
  'heapTotalBytes',
  'externalBytes',
  'uptimeSeconds',
  'cpuUserMs',
  'cpuSystemMs',
]);

export type ObsFields = Record<
  string,
  string | number | boolean | null | undefined
>;

export type ObsQuery = {
  from?: string;
  to?: string;
  action?: string;
  origin?: string;
  code?: string;
  correlation?: string;
  limit?: number;
  cursor?: string;
};

type ObsConfig = {
  enabled: boolean;
  session: string;
  salt: string;
  generation: number;
};

type ObsRecord = {
  schema: 1;
  at: string;
  origin: ObsOrigin;
  category: ObsCategory;
  session: string;
  generation: number;
  [key: string]: unknown;
};

export function obsAction(value: unknown): string {
  return typeof value === 'string' && ACTIONS.has(value) ? value : 'unknown';
}

export function obsCode(value: unknown): string {
  return typeof value === 'string' && CODES.has(value) ? value : 'UNKNOWN';
}

function sanitizeFields(fields: ObsFields): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || !ALLOWED_FIELDS.has(key)) continue;
    if (
      value === null ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    ) {
      clean[key] = value;
    } else if (typeof value === 'string') {
      clean[key] = value.length <= 160 ? value : value.slice(0, 160);
    }
  }
  return clean;
}

function configPath(directory: string): string {
  return join(directory, 'observability.json');
}

function obsDir(directory: string): string {
  return join(directory, 'observability');
}

type ConfigRead = {
  config: ObsConfig | null;
  /** A configuration exists but is unsafe, malformed or cannot be read. */
  unreadable: boolean;
};

function readConfig(directory: string): ConfigRead {
  const path = configPath(directory);
  try {
    checkAncestors(directory);
    checkPrivatePath(directory, 'directory');
    checkPrivatePath(path, 'file');
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<ObsConfig>;
    if (
      typeof parsed.enabled !== 'boolean' ||
      typeof parsed.session !== 'string' ||
      typeof parsed.salt !== 'string' ||
      !Number.isSafeInteger(parsed.generation)
    )
      return { config: null, unreadable: true };
    return {
      config: {
        enabled: parsed.enabled,
        session: parsed.session,
        salt: parsed.salt,
        generation: parsed.generation!,
      },
      unreadable: false,
    };
  } catch (error) {
    return { config: null, unreadable: !isMissing(error) };
  }
}

export function configureObservability(
  directory: string,
  enabled: boolean,
): void {
  directory = resolve(directory);
  try {
    ensurePrivateDirectory(directory);
    const { config: existing, unreadable } = readConfig(directory);
    // Replacing it would drop the salt that links the digests already recorded.
    if (unreadable)
      throw new CommandError(
        'LOCAL_STATE',
        'Existing observability.json is unsafe, malformed or unreadable and was not replaced; restore it as an owned 0600 file, or move it away to start a new configuration',
      );
    const next: ObsConfig = {
      enabled,
      session: existing?.session ?? randomBytes(16).toString('hex'),
      salt: existing?.salt ?? randomBytes(32).toString('hex'),
      generation: (existing?.generation ?? 0) + 1,
    };
    const path = configPath(directory);
    const pending = join(
      directory,
      `.observability.${process.pid}.${randomBytes(4).toString('hex')}.tmp`,
    );
    const fd = createPrivateFile(pending);
    try {
      writeFileSync(fd, JSON.stringify(next) + '\n');
    } finally {
      closeSync(fd);
    }
    renameSync(pending, path);
  } catch (cause) {
    if (cause instanceof CommandError) throw cause;
    throw new CommandError(
      'LOCAL_STATE',
      'Observability configuration could not be updated',
      { cause },
    );
  }
}

const SEGMENT_RE = /^(\d{4}-\d{2}-\d{2})-(\d{2,})\.jsonl$/;

type Segment = {
  name: string;
  path: string;
  day: string;
  index: number;
  size: number;
};

/** Oldest first: by day, then by number, since the name order puts 100 before 99. */
function listSegments(dir: string): Segment[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const result: Segment[] = [];
  for (const name of names) {
    const match = SEGMENT_RE.exec(name);
    if (!match) continue;
    const path = join(dir, name);
    try {
      const stat = lstatSync(path);
      if (stat.isFile())
        result.push({
          name,
          path,
          day: match[1]!,
          index: Number(match[2]),
          size: stat.size,
        });
    } catch {
      /* Ignore concurrently rotated/deleted segments. */
    }
  }
  return result.sort((a, b) =>
    a.day === b.day ? a.index - b.index : a.day < b.day ? -1 : 1,
  );
}

export class Observability {
  readonly directory: string;
  readonly origin: ObsOrigin;
  private config: ObsConfig | null = null;
  private unreadable = false;
  private activeSegment: { day: string; path: string; bytes: number } | null =
    null;
  private degraded = false;
  private dropped = 0;
  private closed = false;

  constructor(directory: string, origin: ObsOrigin) {
    this.directory = resolve(directory);
    this.origin = origin;
    this.refresh();
  }

  get enabled(): boolean {
    return !this.closed && this.config?.enabled === true;
  }

  refresh(): void {
    ({ config: this.config, unreadable: this.unreadable } = readConfig(
      this.directory,
    ));
    if (!this.config?.enabled) this.activeSegment = null;
  }

  opaque(scope: string, value: string): string | undefined {
    const salt = this.config?.salt;
    if (!salt || !value) return undefined;
    return createHmac('sha256', salt)
      .update(`${scope}:${value}`)
      .digest('hex')
      .slice(0, 24);
  }

  record(
    category: ObsCategory,
    fields: ObsFields = {},
    origin: ObsOrigin = this.origin,
  ): void {
    if (this.closed || !this.config?.enabled) return;
    try {
      const now = new Date();
      const entry: ObsRecord = {
        schema: 1,
        at: now.toISOString(),
        origin,
        category,
        session: this.config.session,
        generation: this.config.generation,
        ...sanitizeFields(fields),
      };
      const line = JSON.stringify(entry) + '\n';
      const bytes = Buffer.byteLength(line);
      if (bytes > OBS_LIMITS.line) {
        this.dropped++;
        return;
      }
      const day = entry.at.slice(0, 10);
      const target = this.selectSegment(day, bytes);
      const fd = openSync(
        target,
        constants.O_CREAT |
          constants.O_APPEND |
          constants.O_WRONLY |
          constants.O_NOFOLLOW,
        0o600,
      );
      try {
        writeSync(fd, line);
      } finally {
        closeSync(fd);
      }
      if (this.activeSegment?.path === target)
        this.activeSegment.bytes += bytes;
    } catch {
      this.degraded = true;
      this.dropped++;
      this.activeSegment = null;
    }
  }

  private selectSegment(day: string, incomingBytes: number): string {
    if (
      this.activeSegment &&
      this.activeSegment.day === day &&
      this.activeSegment.bytes + incomingBytes <= OBS_LIMITS.segment
    )
      return this.activeSegment.path;

    const dir = obsDir(this.directory);
    ensurePrivateDirectory(dir);
    const existing = listSegments(dir);
    const today = existing.filter((s) => s.day === day);
    const last = today.at(-1);
    if (last && last.size + incomingBytes <= OBS_LIMITS.segment) {
      this.activeSegment = { day, path: last.path, bytes: last.size };
      return last.path;
    }
    const nextIndex = last ? last.index + 1 : 0;
    const name = `${day}-${String(nextIndex).padStart(2, '0')}.jsonl`;
    const path = join(dir, name);
    this.activeSegment = { day, path, bytes: 0 };
    return path;
  }

  maintain(): void {
    const segments = listSegments(obsDir(this.directory));
    if (segments.length === 0) return;
    const cutoff = new Date(Date.now() - OBS_LIMITS.days * 86_400_000)
      .toISOString()
      .slice(0, 10);
    let totalBytes = segments.reduce((sum, s) => sum + s.size, 0);
    let remaining = segments.length;
    for (const seg of segments) {
      const expired = seg.day < cutoff;
      const overLimit =
        remaining > OBS_LIMITS.segments || totalBytes > OBS_LIMITS.bytes;
      if (!expired && !overLimit) break;
      try {
        unlinkSync(seg.path);
        totalBytes -= seg.size;
        remaining--;
        if (this.activeSegment?.path === seg.path) this.activeSegment = null;
      } catch {
        this.degraded = true;
      }
    }
  }

  status() {
    this.refresh();
    const configured = this.config === null ? null : this.config.enabled;
    const degraded = this.degraded || this.unreadable;
    return {
      configured,
      enabled: this.enabled,
      effective: this.enabled,
      degraded,
      dropped: this.dropped,
      session: this.config?.session ?? null,
      generation: this.config?.generation ?? 0,
      limits: { ...OBS_LIMITS },
      directory: obsDir(this.directory),
      scope: 'process-counters',
      captureCompleteness: degraded || this.dropped > 0 ? 'partial' : 'unknown',
    };
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

export function queryObservability(directory: string, query: ObsQuery = {}) {
  directory = resolve(directory);
  const limit = query.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500)
    throw new CommandError(
      'INVALID_ARGUMENT',
      'limit must be an integer from 1 to 500',
    );
  if (query.origin !== undefined && !ORIGINS.has(query.origin as ObsOrigin))
    throw new CommandError('INVALID_ARGUMENT', 'Invalid observability origin');
  if (query.action !== undefined && !ACTIONS.has(query.action))
    throw new CommandError('INVALID_ARGUMENT', 'Invalid observability action');
  if (query.code !== undefined && !CODES.has(query.code))
    throw new CommandError('INVALID_ARGUMENT', 'Invalid observability code');
  const fromMs = query.from === undefined ? undefined : Date.parse(query.from);
  const toMs = query.to === undefined ? undefined : Date.parse(query.to);
  if (query.from !== undefined && Number.isNaN(fromMs))
    throw new CommandError('INVALID_ARGUMENT', 'Invalid --from ISO timestamp');
  if (query.to !== undefined && Number.isNaN(toMs))
    throw new CommandError('INVALID_ARGUMENT', 'Invalid --to ISO timestamp');
  let offset = 0;
  if (query.cursor !== undefined) {
    if (!/^\d+$/.test(query.cursor))
      throw new CommandError('INVALID_ARGUMENT', 'Invalid cursor');
    offset = Number(query.cursor);
  }
  const dir = obsDir(directory);
  try {
    checkAncestors(directory);
    checkPrivatePath(directory, 'directory');
  } catch (cause) {
    if (cause instanceof CommandError) throw cause;
    if (!isMissing(cause))
      throw new CommandError(
        'LOCAL_STATE',
        'Observability directory could not be inspected',
        { cause },
      );
  }
  const records: ObsRecord[] = [];
  let matched = 0;
  let skipped = 0;
  let truncated = false;
  const segments = listSegments(dir);
  for (const seg of segments) {
    let raw: string;
    try {
      const fd = openSync(seg.path, constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const st = fstatSync(fd);
        if (!st.isFile() || st.size > OBS_LIMITS.segment * 2) continue;
        raw = readFileSync(fd, 'utf8');
      } finally {
        closeSync(fd);
      }
    } catch {
      continue;
    }
    for (const line of raw.split('\n')) {
      if (!line) continue;
      let rec: ObsRecord;
      try {
        rec = JSON.parse(line) as ObsRecord;
      } catch {
        continue;
      }
      if (rec.schema !== 1 || typeof rec.at !== 'string') continue;
      const atMs = Date.parse(rec.at);
      if (fromMs !== undefined && atMs < fromMs) continue;
      if (toMs !== undefined && atMs > toMs) continue;
      if (query.origin !== undefined && rec.origin !== query.origin) continue;
      if (query.action !== undefined && rec.action !== query.action) continue;
      if (query.code !== undefined && rec.code !== query.code) continue;
      if (
        query.correlation !== undefined &&
        rec.correlation !== query.correlation
      )
        continue;
      matched++;
      if (skipped < offset) {
        skipped++;
        continue;
      }
      if (records.length < limit) records.push(rec);
      else truncated = true;
    }
  }
  return {
    records,
    matched,
    truncated,
    nextCursor: truncated ? String(offset + records.length) : null,
    segments: segments.length,
    bytes: segments.reduce((sum, s) => sum + s.size, 0),
  };
}

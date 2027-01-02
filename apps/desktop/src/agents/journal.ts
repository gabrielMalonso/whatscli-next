import type { Call, ReadCommand } from '../bridge.ts';
import { rows } from '../conversation/message.ts';
import type { Fields } from '../conversation/message.ts';
import { record as fields } from '../json.ts';
import { number, text as string } from '../list/rows.ts';

/**
 * What the owner wrote has one of these keys. `whatscli-tui-` is of the terminal interface, which
 * was retired on 2027-01-02: what was sent from it stays in the journals of accounts in use, and
 * without its prefix would show as an agent's.
 */
const ownerKeys = ['whatscli-desktop-', 'whatscli-tui-'];
const isOfAgent = (key: string): boolean =>
  !ownerKeys.some((prefix) => key.startsWith(prefix));
const attemptKind = 'operation-attempt';
/** The most journal entries the runtime gives at once. */
export const pageOfEvents = 100;
const sequence = (row: Fields): number => number(row.sequence) ?? 0;

/** One thing an agent did, as the runtime wrote it down just before it was done. */
export type Act = {
  sequence: number;
  /** When, in milliseconds. */
  at: number;
  key: string;
  kind: string;
  /**
   * The address the agent named, which can be the other one of the person. Empty for a favorite
   * sticker that was named alone: it is of no conversation.
   */
  jid: string;
  messageId: string | null;
};

/** A runtime from before `kind` gives every entry, or refuses it as wrong. */
export class OldRuntime extends Error {}

/**
 * What one account wrote down before each send, reaction and mark, read once and then only what is
 * new. The list, the conversation and the page of the agents all ask here.
 */
export class Journal {
  /** The key of each recorded send, by message ID. */
  private readonly sends = new Map<string, string>();
  /** Every address that an agent sent something to. */
  private readonly agentChats = new Set<string>();
  /** What agents did, the oldest first, without a gap up to now. Another array when it changes. */
  acts: readonly Act[] = [];
  /** The oldest and newest entries read, or null before the first read. */
  private range: { oldest: number; newest: number; key: unknown } | null = null;
  /** Whether every entry was read. */
  complete = false;
  private readonly call: (command: ReadCommand) => ReturnType<Call>;
  private readonly changed: () => void;

  constructor(
    call: (command: ReadCommand) => ReturnType<Call>,
    changed: () => void,
  ) {
    this.call = call;
    this.changed = changed;
  }

  /** The key a message was sent under, when the runtime recorded one. */
  keyOf(id: string): string | undefined {
    return this.sends.get(id);
  }

  isAgent(id: string): boolean {
    const key = this.sends.get(id);
    return key !== undefined && isOfAgent(key);
  }

  agentsWroteTo(jids: readonly string[]): boolean {
    return jids.some((jid) => this.agentChats.has(jid));
  }

  /** Reads what is new, and once everything from before. */
  async read(): Promise<void> {
    if (this.range && !(await this.readNew(this.range))) this.forget();
    if (!this.range) {
      const latest = await this.attempts(0, pageOfEvents);
      this.acts = this.add(latest);
      const [oldest, newest] = [latest[0], latest.at(-1)];
      if (oldest && newest)
        this.range = {
          oldest: sequence(oldest),
          newest: sequence(newest),
          key: fields(newest.data)?.key,
        };
      // Fewer than asked for: there is nothing before them.
      this.complete = latest.length < pageOfEvents;
      this.changed();
    }
    const { range } = this;
    if (this.complete || !range) return;
    const before: Act[] = [];
    for (let after = 0; after < range.oldest - 1;) {
      const page = await this.attempts(after);
      for (const act of this.add(page))
        if (act.sequence < range.oldest) before.push(act);
      const last = page.at(-1);
      if (!last || sequence(last) <= after) break;
      after = sequence(last);
    }
    this.acts = [...before, ...this.acts];
    this.complete = true;
    this.changed();
  }

  /** False when the journal is not the one read before, such as after a restored backup. */
  private async readNew(range: NonNullable<Journal['range']>) {
    for (let after = range.newest - 1; ; after = range.newest) {
      const page = await this.attempts(after);
      if (after < range.newest) {
        const known = page.shift();
        if (
          !known ||
          sequence(known) !== range.newest ||
          fields(known.data)?.key !== range.key
        )
          return false;
      }
      const last = page.at(-1);
      if (!last || sequence(last) <= range.newest) return true;
      const acts = this.add(page);
      if (acts.length) this.acts = [...this.acts, ...acts];
      range.newest = sequence(last);
      range.key = fields(last.data)?.key;
      this.changed();
    }
  }

  private forget(): void {
    this.sends.clear();
    this.agentChats.clear();
    this.acts = [];
    this.range = null;
    this.complete = false;
  }

  private async attempts(after: number, tail?: number): Promise<Fields[]> {
    const page = rows(
      await this.call({
        command: 'events',
        after,
        kind: attemptKind,
        ...(tail === undefined ? {} : { tail }),
      }),
    );
    if (page.some(({ kind }) => kind !== undefined && kind !== attemptKind))
      throw new OldRuntime();
    return page;
  }

  /** What of it agents did. */
  private add(page: readonly Fields[]): Act[] {
    return page.flatMap((row) => {
      const data = fields(row.data);
      const messageId = string(data?.messageId);
      const [key, named, kind] = [data?.key, data?.jid, data?.kind].map(string);
      const jid = named ?? (kind === 'favorite-sticker' ? '' : null);
      if (messageId && key) this.sends.set(messageId, key);
      if (!key || jid == null || !isOfAgent(key)) return [];
      // Marks have no message, and a reaction answers nobody.
      if (messageId && kind !== 'react') this.agentChats.add(jid);
      const at = number(row.at);
      return kind && at !== null
        ? [{ sequence: sequence(row), at, key, kind, jid, messageId }]
        : [];
    });
  }
}

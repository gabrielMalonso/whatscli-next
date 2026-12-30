import { record } from '../../../src/protocol.js';
import type { Ask, Attempt, Message } from './tui-types.js';

/** Keys of messages typed in this program. */
export const ownKey = 'whatscli-tui-';
/** The owner also types in the desktop app (apps/desktop). Every other key is an agent's. */
const byOwner = (key: string): boolean =>
  key.startsWith(ownKey) || key.startsWith('whatscli-desktop-');

/** What the runtime recorded before each send, reaction and mark, so it is known who did it. */
export class Journal {
  /** Newest first. */
  private readonly attempts: Attempt[] = [];
  private readonly byMessage = new Map<string, Attempt>();
  private readonly byKey = new Map<string, Attempt>();
  private complete = false;

  constructor(private readonly ask: Ask) {}

  /** Who wrote an own message: this screen, an agent, or another device. */
  origin(message: Pick<Message, 'fromMe' | 'id'>): 'here' | 'agent' | 'device' {
    const attempt = message.fromMe
      ? this.byMessage.get(message.id ?? '')
      : undefined;
    if (!attempt) return 'device';
    if (attempt.key.startsWith(ownKey)) return 'here';
    return byOwner(attempt.key) ? 'device' : 'agent';
  }

  /** The message of a send, also of one whose answer was lost. */
  messageOf(key: string): string | null {
    return this.byKey.get(key)?.messageId ?? null;
  }

  byAgents(): Attempt[] {
    return this.attempts.filter((attempt) => !byOwner(attempt.key));
  }

  private add(rows: { sequence: number; at: number; data: unknown }[]): void {
    for (const { sequence, at, data } of rows) {
      const value = record(data);
      if (typeof value?.key !== 'string' || this.byKey.has(value.key)) continue;
      const attempt = { ...(value as Omit<Attempt, 'at'>), sequence, at };
      this.byKey.set(attempt.key, attempt);
      if (attempt.messageId) this.byMessage.set(attempt.messageId, attempt);
      this.attempts.push(attempt);
    }
    this.attempts.sort((a, b) => b.sequence - a.sequence);
  }

  /** The attempts since the last read; the first time, only the latest ones. */
  async load(): Promise<void> {
    const kind = 'operation-attempt';
    const newest = this.attempts[0]?.sequence;
    if (newest === undefined) {
      this.add(
        await this.ask({ command: 'events', after: 0, tail: 100, kind }),
      );
      return;
    }
    for (let after = newest; ;) {
      const rows = await this.ask<
        { sequence: number; at: number; data: unknown }[]
      >({ command: 'events', after, kind });
      this.add(rows);
      if (rows.length < 100) return;
      after = rows.at(-1)!.sequence;
    }
  }

  /** Older attempts, so older messages also show which ones agents sent. */
  async backfill(stopped: () => boolean, changed: () => void): Promise<void> {
    if (this.complete) return;
    const oldest = this.attempts.at(-1)?.sequence;
    // The latest ones were not read yet: nothing says where the older ones end.
    if (oldest === undefined) return;
    try {
      for (let after = 0; after < oldest && !stopped();) {
        const rows = await this.ask<
          { sequence: number; at: number; data: unknown }[]
        >({ command: 'events', after, kind: 'operation-attempt' });
        this.add(rows);
        after = rows.at(-1)?.sequence ?? oldest;
      }
      this.complete = true;
      changed();
    } catch {
      // The next refresh tries again.
    }
  }
}

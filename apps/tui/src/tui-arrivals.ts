import { isLid, isPn } from '../../../src/identity.js';
import { record } from '../../../src/protocol.js';
import { isListed, jidsOf } from './tui-chats.js';
import type { Arrival } from './tui-notify.js';
import type { Ask, ChatRow, Message } from './tui-types.js';

/** After this long without the journal, what arrived meanwhile is no longer news. */
const missedMs = 60000;

/** Finds which messages have just arrived, for the notifications. */
export class Arrivals {
  /** The journal entry up to which arrivals were told, and when that was read. */
  private heard: { sequence: number; at: number } | null = null;

  constructor(
    private readonly ask: Ask,
    private readonly now: () => number,
    /** The newest chats of the main list. */
    private readonly newestChats: () => Promise<ChatRow[]>,
    private readonly title: (chat: ChatRow) => string,
    /** The messages of a chat read for them. */
    private readonly page: number,
  ) {}

  /**
   * What the journal recorded as arriving now: `notify`, never the `append` of
   * history, own sends and messages that waited for a reconnection.
   */
  async load(
    arrived: (arrival: Arrival) => void,
    sequence: number,
  ): Promise<void> {
    const at = this.now();
    const { heard } = this;
    if (
      heard &&
      heard.sequence < sequence &&
      Math.abs(at - heard.at) <= missedMs
    ) {
      const chats = new Map<string, Map<string, number>>();
      for (let after = heard.sequence; ;) {
        const rows = await this.ask<
          { sequence: number; at: number; data: unknown }[]
        >({ command: 'events', after, kind: 'messages.upsert' });
        for (const row of rows) {
          const data = record(row.data);
          if (data?.type !== 'notify' || !Array.isArray(data.keys)) continue;
          for (const item of data.keys) {
            const { remoteJid: jid, id, fromMe } = record(item) ?? {};
            if (typeof jid !== 'string' || typeof id !== 'string') continue;
            if (fromMe !== false || (!isPn(jid) && !isLid(jid))) continue;
            chats.set(
              jid,
              (chats.get(jid) ?? new Map<string, number>()).set(id, row.at),
            );
          }
        }
        after = rows.at(-1)?.sequence ?? after;
        sequence = Math.max(sequence, after);
        if (rows.length < 100) break;
      }
      // Their newest activity puts these chats on the main list's first page.
      const rows = chats.size ? await this.newestChats() : [];
      const arrivals: Arrival[] = [];
      for (const chat of rows.filter(isListed)) {
        const ids = new Map(
          jidsOf(chat).flatMap((jid) => [...(chats.get(jid) ?? [])]),
        );
        if (!ids.size) continue;
        const messages = await this.ask<Message[]>({
          command: 'messages',
          jid: chat.jid,
          limit: this.page,
          offset: 0,
        });
        arrivals.push({
          jid: chat.jid,
          jids: jidsOf(chat),
          name: this.title(chat),
          messages: messages.flatMap((message) => {
            const stored = ids.get(message.id ?? '');
            return stored === undefined || message.fromMe !== false
              ? []
              : [{ message, at: stored }];
          }),
        });
      }
      arrivals.forEach(arrived);
    }
    this.heard = { sequence, at };
  }
}

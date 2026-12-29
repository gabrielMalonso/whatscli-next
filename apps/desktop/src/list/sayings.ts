import type { Call, ReadCommand } from '../bridge.ts';
import { record } from '../json.ts';
import { sameSaying, saying } from './previews.ts';
import type { Latest, Saying } from './previews.ts';
import type { ChatRow } from './rows.ts';

/** The type goes when the message is deleted, and comes when its content does. */
export const previewKey = ({ last, timestamp }: ChatRow): string =>
  `${last.id} ${last.contentType} ${timestamp}`;

type Heard = { key: string; says: Saying | null };

/** What each chat of an account says, for the height of its row. */
export class Sayings {
  /**
   * What the messages say when the list of chats says less. They stay after the preview goes, so
   * that no height changes for scrolling back.
   */
  private readonly read = new Map<string, Heard>();
  /** Read, and waiting for the rest of the screen: all the heights change at once. */
  private readonly heard = new Map<ChatRow, Heard>();
  private readonly listed = new WeakMap<ChatRow, { says: Saying | null }>();

  of(chat: ChatRow): Saying | null {
    const read = this.read.get(chat.jid);
    if (read?.key === previewKey(chat)) return read.says;
    let listed = this.listed.get(chat);
    if (!listed) {
      listed = { says: saying(chat, undefined) };
      this.listed.set(chat, listed);
    }
    // Until the new message is read, the row keeps the height of the one before.
    return chat.last.said ? listed.says : (read?.says ?? listed.says);
  }

  hear(chat: ChatRow, latest: Latest): void {
    this.heard.set(chat, { key: previewKey(chat), says: saying(chat, latest) });
  }

  /** Everything on screen was read. Returns whether a chat now says something else. */
  settle(): boolean {
    let changed = false;
    for (const [chat, heard] of this.heard) {
      if (sameSaying(heard.says, this.of(chat))) continue;
      this.read.set(chat.jid, heard);
      changed = true;
    }
    this.heard.clear();
    return changed;
  }
}

/** Reads pages of chats, with what their last messages say where the runtime can tell. */
export class Texts {
  /** The runtime is from before those texts, until the list shows again. */
  textless = false;
  private readonly call: (command: ReadCommand) => ReturnType<Call>;

  constructor(call: (command: ReadCommand) => ReturnType<Call>) {
    this.call = call;
  }

  readonly page = async (command: ReadCommand): Promise<unknown> => {
    if (command.command === 'chats' && !this.textless)
      try {
        return await this.call({
          ...command,
          include: ['contact', 'last-message-text'],
        });
      } catch (error) {
        if (record(error)?.code !== 'INVALID_ARGUMENT') throw error;
        this.textless = true;
      }
    return this.call(command);
  };
}

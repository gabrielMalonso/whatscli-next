import { excerpt, sameFound } from './tui-messages.js';
import { graphemes } from './tui-screen.js';
import type { Ask, FoundMessage, Message } from './tui-types.js';

/** Typing rests this long before the runtime searches messages. */
export const searchDelayMs = 250;
/** Shorter text matches almost every message. */
export const searchMinimum = 2;
const foundPage = 50;

/** The search for messages with some text, one page at a time. */
export class Search {
  /** `short` also when nothing is searched. */
  state: 'short' | 'waiting' | 'more' | 'done' | 'failed' = 'short';
  /** Newest first. */
  found: FoundMessage[] = [];
  /** The search on screen. Answers to any other one are dropped. */
  private lookup = { query: '', offset: 0, busy: false };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private stopped = false;

  constructor(
    private readonly ask: Ask,
    private readonly changed: () => void,
  ) {}

  stop(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  /** Starts over for this text, once typing rests. False when it is the same text. */
  start(query: string): boolean {
    if (query === this.lookup.query) return false;
    clearTimeout(this.timer);
    this.lookup = { query, offset: 0, busy: false };
    this.found = [];
    this.state = 'short';
    if (graphemes(query).length < searchMinimum) return true;
    this.state = 'waiting';
    this.timer = setTimeout(() => {
      this.state = 'more';
      void this.more();
    }, searchDelayMs);
    return true;
  }

  retry(): void {
    if (this.state !== 'failed') return;
    this.state = 'more';
    void this.more();
  }

  /** Reads the next page of results. */
  async more(): Promise<void> {
    const { lookup } = this;
    if (lookup.busy || this.state !== 'more') return;
    lookup.busy = true;
    let page: Message[] | null = null;
    try {
      page = await this.ask<Message[]>({
        command: 'search',
        query: lookup.query,
        limit: foundPage,
        offset: lookup.offset,
      });
    } catch {
      // Said in the list, where scrolling or typing tries again.
    }
    if (lookup !== this.lookup || this.stopped) return;
    lookup.busy = false;
    if (page) {
      lookup.offset += page.length;
      for (const message of page) {
        if (message.jid === null) continue;
        const item: FoundMessage = {
          jid: message.jid,
          message,
          excerpt: excerpt(message.text ?? '', lookup.query),
        };
        // A message that arrived since moves the pages by one.
        if (!this.found.some((other) => sameFound(other, item)))
          this.found.push(item);
      }
      this.state = page.length === foundPage ? 'more' : 'done';
    } else this.state = 'failed';
    this.changed();
  }
}

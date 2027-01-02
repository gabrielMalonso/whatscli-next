import type { Call, ReadCommand } from '../bridge.ts';
import {
  itemsOf,
  messagesQuery,
  pageSize,
  place,
  readMessages,
} from '../conversation/message.ts';
import type { ChatCall, Message } from '../conversation/message.ts';
import type { Far, History, Side, Target } from '../conversation/history.ts';
import { record } from '../json.ts';
import { text } from '../list/rows.ts';

type Messages = readonly Message[];
/** One past the end of either side is null: nothing more is there. */
type Page = { messages: Message[]; next: string | null; before: string | null };

const rowsOf = (messages: Messages, calls: readonly ChatCall[]) =>
  itemsOf(messages, () => 'other', new Date(), calls);
const secondOf = (message: Message | undefined) => message?.timestamp ?? 0;

/** Those of a page that are not known. */
function others(page: Messages, known: Messages): Messages {
  const keys = new Set(known.map(({ key }) => key));
  return page.filter(({ key }) => !keys.has(key));
}

/** One page beside a place, newest first. */
async function read(history: History, command: ReadCommand): Promise<Page> {
  const answer = record(await history.call(history.account, command));
  const messages = readMessages(answer?.messages, history.jid);
  return {
    messages: 'beforeId' in command ? messages : messages.reverse(),
    next: text(answer?.next),
    before: text(answer?.before),
  };
}

/** An instant, so the time zone says nothing. */
const sinceQuery = (jid: string, seconds: number) =>
  ({
    command: 'messages-since',
    jid,
    since: new Date(seconds * 1000).toISOString(),
    timeZone: 'UTC',
    limit: pageSize,
    include: ['media-preview'],
  }) satisfies ReadCommand;

const readSince = (history: History, seconds: number): Promise<Page> =>
  read(history, sinceQuery(history.jid, seconds));

/**
 * A part of the conversation that does not reach the newest messages, as `Far` says. The runtime
 * names the places where it ends, so each page goes on exactly from there. It is in this file
 * because only the calendar goes there, and the app starts without either.
 */
class Past implements Far {
  list: Messages;
  private older: string | null;
  private newer: string | null;
  private readonly history: History;

  constructor(history: History, { messages, before, next }: Page) {
    this.history = history;
    this.list = messages;
    this.older = before;
    this.newer = next;
  }

  get hasOlder(): boolean {
    return this.older !== null;
  }

  /** Whether it has all from then on, up to where it ends. */
  has(from: number): boolean {
    return (
      (!this.hasOlder || secondOf(this.list.at(-1)) < from) &&
      secondOf(this.list[0]) >= from
    );
  }

  async more(side: Side): Promise<void> {
    if (side === 'hasOlder' && !this.hasOlder) return;
    const { history } = this;
    const query = messagesQuery(history.jid, 0);
    if (side === 'hasOlder') {
      const page = await read(history, { ...query, beforeId: this.older! });
      this.older = page.next;
      this.list = [...this.list, ...others(page.messages, this.list)];
    } else {
      const page = await read(history, { ...query, afterId: this.newer! });
      this.newer = page.next;
      this.list = [...others(page.messages, this.list), ...this.list];
    }
    this.join();
  }

  /** Those of `keys` can have changed, and others can now be before the oldest. */
  async reread(keys: Iterable<string | undefined>): Promise<void> {
    const oldest = this.list.at(-1)!;
    const wanted = new Set(keys);
    if (!this.hasOlder) wanted.add(oldest.key);
    for (const key of wanted) {
      const index = this.list.findIndex((message) => message.key === key);
      if (index < 0) continue;
      const from = this.list[index + pageSize / 2] ?? this.list.at(-1)!;
      const page = await readSince(this.history, secondOf(from));
      const now = place(this.list, page.messages);
      if (!now) {
        // The runtime no longer has what is on screen.
        if (this.history.past === this) this.history.past = null;
        return;
      }
      this.list = now;
      if (from.key === oldest.key) this.older ??= page.before;
    }
    this.join();
  }

  favored(change: (messages: Messages) => Messages): void {
    this.list = change(this.list);
  }

  around(message: Message): Call {
    return async (account, command) => {
      const { include = [] } = command.command === 'messages' ? command : {};
      const query = sinceQuery(this.history.jid, secondOf(message));
      const answer = await this.history.call(account, { ...query, include });
      return record(answer)?.messages;
    };
  }

  /** It becomes a part of the newest ones once it reaches them, unless the person left it. */
  join(): void {
    const { history, list } = this;
    if (history.past !== this) return;
    const keys = new Set(list.map(({ key }) => key));
    const first = history.list.findIndex(({ key }) => keys.has(key));
    if (first < 0 && this.newer !== null) return;
    // What this has goes over what was known, down to its end.
    history.list = [...history.list.slice(0, Math.max(0, first)), ...list];
    history.hasOlder = this.hasOlder;
    history.past = null;
  }
}

/**
 * The date goes where the one on top is, which so says this day as soon as the person scrolls. Its
 * color goes, also with less motion: nothing moves.
 */
const land: NonNullable<Target['land']> = (row, area, onTop) => {
  const date = row.querySelector('.day') ?? row;
  const topOf = (element: Element) => element.getBoundingClientRect().top;
  area.scrollTop += topOf(date) - topOf(area) - onTop.offsetTop + 1;
  date.animate(
    { color: ['var(--main-text)', 'var(--main-text)', 'var(--text-soft)'] },
    1600,
  );
};

/**
 * Goes to the first message from a second on that can be shown, in one read however far it is. The
 * last one, when nothing from then on can be shown.
 */
export function goSince(history: History, from: number): void {
  const isWanted = history.take(async () => {
    const { messages } = history.snapshot();
    const { past } = history;
    if (
      !history.hasOlder ||
      (history.list.length && secondOf(history.list.at(-1)) < from)
    )
      history.past = null;
    else if (!(past instanceof Past && past.has(from))) {
      history.show({ reading: 'message' });
      const page = await readSince(history, from);
      if (!isWanted()) return undefined;
      const found = page.messages.length ? new Past(history, page) : null;
      history.past = found;
      found?.join();
    }
    const now = () => (history.past ?? history).list;
    const first = () =>
      rowsOf(
        now().filter((message) => secondOf(message) >= from),
        history.callsNow().filter(({ at }) => at! >= from),
      )[0];
    // The day can begin with one, which shows once what is before it is here too.
    if (await history.beginsWithCall(from)) {
      if (!isWanted()) return undefined;
      await (history.past ?? history).more('hasOlder');
    }
    if (!isWanted()) return undefined;
    while (!first() && history.past) {
      await history.past.more('hasNewer');
      if (!isWanted()) return undefined;
    }
    const row = first() ?? rowsOf(now(), history.callsNow()).at(-1);
    return row
      ? {
          key: row.key,
          // It comes from above, so not what is after all that was there.
          glides: now() === messages || from < secondOf(messages.at(-1)),
          land,
        }
      : null;
  });
}

import type { Call, ReadCommand } from '../bridge.ts';
import type { People } from '../conversation/people.ts';
import { latestRead, preview, readLatest } from './previews.ts';
import type { Latest, Preview, Saying } from './previews.ts';
import type { Found } from './results.ts';
import type { ChatRow } from './rows.ts';
import { previewKey, Sayings } from './sayings.ts';

/** Reads of previews and names at once. The bridge runs four calls per account. */
const lanes = 3;
/** Chats whose preview is kept after they leave the screen. */
const keptPreviews = 200;
const hourMs = 3_600_000;

type Known = {
  /** The last message, its type and the activity it was read for. */
  key: string;
  turn: number;
  failed: boolean;
  latest: Latest;
};
const nothing: Latest = {
  last: null,
  message: null,
  reaction: null,
  files: null,
};

/** Whether a message can still change without a newer one: a tick, an edit, a deletion. */
function settled({ last, message }: Latest, now: number): boolean {
  if (!message) return true;
  // The last one is not shown, and nothing in the row tells when this one changes.
  if (message.id !== last) return false;
  if (message.fromMe && message.status !== null && message.status < 4)
    return false;
  return now - (message.timestamp ?? 0) * 1000 > hourMs;
}

/** What the rows on screen say of their last messages, which is read only for those. */
export class Lines {
  private visible: readonly ChatRow[] = [];
  private visibleFound: readonly Found[] = [];
  private readonly previews = new Map<string, Known>();
  private readonly sayings = new Sayings();
  private running = 0;
  /** One more for each change of the account. */
  private turn = 0;
  private readonly call: (command: ReadCommand) => ReturnType<Call>;
  private readonly people: People;
  private readonly clock: () => number;
  /** Whether the list is shown, and whether with the starred messages. */
  private readonly state: () => { shown: boolean; starred: boolean };
  /** Of the rows themselves, or only of what they say. */
  private readonly changed: (rows: boolean) => void;

  constructor(
    call: (command: ReadCommand) => ReturnType<Call>,
    people: People,
    clock: () => number,
    state: () => { shown: boolean; starred: boolean },
    changed: (rows: boolean) => void,
  ) {
    this.call = call;
    this.people = people;
    this.clock = clock;
    this.state = state;
    this.changed = changed;
  }

  /** What was read can be old now. */
  change(): void {
    this.turn++;
  }

  /** What is on screen. */
  look(chats: readonly ChatRow[], found: readonly Found[]): void {
    this.visible = chats;
    this.visibleFound = found;
  }

  of(chat: ChatRow): Preview {
    const known = this.previews.get(chat.jid);
    return preview(chat, known?.latest, this.people.mentioned, (id) =>
      this.people.journal.isAgent(id),
    );
  }

  /** What decides the height of its row. */
  says(chat: ChatRow): Saying | null {
    return this.sayings.of(chat);
  }

  /** Previews come after the rows, a few at a time, and names after what mentions them. */
  read(): void {
    if (!this.state().shown) return;
    const { authors, mentions } = this.named();
    this.people.want([...authors, ...mentions]);
    // Which numbers are the account's own is known only then.
    if (mentions.length || this.visible.some(({ last }) => last.fromMe))
      this.people.start();
    while (this.running < lanes) {
      const job = this.nextPreview();
      if (!job) break;
      this.running++;
      void job.finally(() => {
        this.running--;
        this.changed(false);
        this.read();
      });
    }
    if (!this.running && this.sayings.settle()) this.changed(true);
  }

  private nextPreview(): Promise<void> | null {
    for (const chat of this.visible) {
      const known = this.previews.get(chat.jid);
      const key = previewKey(chat);
      if (
        known?.key === key &&
        (known.turn === this.turn ||
          (!known.failed && settled(known.latest, this.clock())))
      )
        continue;
      const next: Known = {
        key,
        turn: this.turn,
        failed: false,
        // The text stays while it is read again, but a reaction only with its activity.
        latest: known?.key === key ? known.latest : nothing,
      };
      this.previews.delete(chat.jid);
      this.previews.set(chat.jid, next);
      for (const jid of this.previews.keys()) {
        if (this.previews.size <= keptPreviews) break;
        this.previews.delete(jid);
      }
      return this.call({
        command: 'messages',
        jid: chat.jid,
        limit: latestRead,
        offset: 0,
      })
        .then((data) => {
          next.latest = readLatest(data, chat);
          this.sayings.hear(chat, next.latest);
        })
        .catch(() => {
          // The row says less until the next change tries again.
          next.failed = true;
        });
    }
    return null;
  }

  /** Who the rows on screen name. */
  private named(): { authors: string[]; mentions: string[] } {
    const latest = this.visible.flatMap(
      ({ jid }) => this.previews.get(jid)?.latest ?? [],
    );
    return {
      authors: [
        ...latest.flatMap(({ reaction, message }) => [reaction, message]),
        // A result of a search does not say who wrote it.
        ...(this.state().starred
          ? this.visibleFound.map(({ brief }) => brief)
          : []),
      ].flatMap((row) =>
        row && !row.fromMe && row.participant ? [row.participant] : [],
      ),
      mentions: [
        ...latest.flatMap(({ reaction, message }) => [
          ...(reaction?.target?.mentions ?? []),
          ...(message?.mentions ?? []),
        ]),
        ...this.visibleFound.flatMap(({ brief }) => brief.mentions),
      ],
    };
  }
}

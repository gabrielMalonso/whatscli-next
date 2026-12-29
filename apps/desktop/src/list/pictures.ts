import type { BridgeEvent, Call } from '../bridge.ts';
import { record } from '../json.ts';
import { list, text } from './rows.ts';

export type Look = {
  toUrl: (blob: Blob) => string;
  dropUrl: (url: string) => void;
};

type Entry = {
  account: string;
  jid: string;
  url: string | null;
  /** As the runtime gave it: the same picture again changes nothing on screen. */
  data: string;
  /** How many draw it, and how many of those are on screen. */
  holders: number;
  seen: number;
  /** When to ask the runtime again, while it is on screen. */
  next: number;
};

/** What the runtime takes in one request. */
const most = 50;
/** A row that passes by while scrolling is not asked for. */
const settles = 120;
/** The runtime asks WhatsApp for about one a second. */
const pendingWait = 2000;
/** Nobody tells that a picture changed, and the runtime answers from its own copy. */
const knownWait = 5 * 60_000;
const unknownWait = 60_000;
/** In memory, of every account: some thousands of pictures. */
const limit = 8 * 1024 * 1024;

/** What the runtime takes for a person or a group. One wrong address refuses the whole request. */
const address =
  /^(?:[1-9]\d{7,14}@s\.whatsapp\.net|[1-9]\d*@lid|[1-9]\d*(?:-\d+)?@g\.us)$/;

/** The number of an account is what its runtime says, so its own address is known. */
export const ownJid = (account: string): string => `${account}@s.whatsapp.net`;

/** A JPEG by its first bytes, or null: what the runtime says about the type is not used. */
function jpeg(data: string): Blob | null {
  try {
    const bytes = Uint8Array.from(atob(data), (one) => one.charCodeAt(0));
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      ? new Blob([bytes], { type: 'image/jpeg' })
      : null;
  } catch {
    return null;
  }
}

/** What a picture takes: the file and its text. One without a picture takes a little too. */
const sizeOf = ({ data }: Entry): number => 256 + data.length * 1.75;

/**
 * The small profile pictures of every account, in memory only. The runtime is asked for those on
 * screen, and asked again while WhatsApp has not answered it.
 */
export class Pictures {
  /** The one used longest ago first. */
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private readonly connected = new Set<string>();
  private readonly online = new Set<string>();
  private readonly asking = new Set<string>();
  /** Their runtime is from before pictures. */
  private readonly older = new Set<string>();
  private readonly call: Call;
  private readonly look: Look;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private hidden = false;

  constructor(call: Call, look: Look) {
    this.call = call;
    this.look = look;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Null for no picture, and while nobody knows. */
  readonly url = (account: string, jid: string): string | null =>
    this.entries.get(`${account} ${jid}`)?.url ?? null;

  /** For whoever draws it. It is asked for only while `see` says that it is on screen. */
  hold(account: string, jid: string) {
    const key = `${account} ${jid}`;
    const entry: Entry = this.entries.get(key) ?? {
      account,
      jid,
      url: null,
      data: '',
      holders: 0,
      seen: 0,
      next: 0,
    };
    this.entries.delete(key);
    this.entries.set(key, entry);
    entry.holders++;
    let seen = false;
    const see = (now: boolean) => {
      if (now === seen) return;
      seen = now;
      entry.seen += now ? 1 : -1;
      if (now) {
        entry.next = Math.max(entry.next, Date.now() + settles);
        this.pump();
      }
    };
    return {
      see,
      release: () => {
        see(false);
        entry.holders--;
        this.trim();
      },
    };
  }

  /** The web view could not draw it. */
  readonly refuse = (account: string, jid: string): void => {
    const entry = this.entries.get(`${account} ${jid}`);
    if (entry && this.show(entry, null, entry.data)) this.tell();
  };

  readonly receive = (event: BridgeEvent): void => {
    if (event.type === 'changed') return;
    const states = event.type === 'accounts' ? event.accounts : [event];
    for (const { account, status, online } of states) {
      const connected = status === 'connected';
      const back = connected && !this.connected.has(account);
      const open = connected && online === true;
      const opened = open && !this.online.has(account);
      this.connected[connected ? 'add' : 'delete'](account);
      this.online[open ? 'add' : 'delete'](account);
      if (back) this.older.delete(account);
      for (const [key, entry] of this.entries) {
        if (entry.account !== account) continue;
        if (!connected && !entry.holders) this.drop(key, entry);
        // With its connection, the runtime can bring what it did not have.
        else if (back || (opened && !entry.url)) entry.next = 0;
      }
    }
    this.pump();
  };

  /** Nothing is asked while nobody sees the window. */
  readonly setVisible = (visible: boolean): void => {
    this.hidden = !visible;
    this.pump();
  };

  private tell(): void {
    for (const listener of this.listeners) listener();
  }

  /** Whether anything changed. */
  private show(entry: Entry, blob: Blob | null, data: string): boolean {
    const before = entry.url;
    entry.url = blob && this.look.toUrl(blob);
    entry.data = data;
    if (before) this.look.dropUrl(before);
    return before !== entry.url;
  }

  private drop(key: string, entry: Entry): void {
    this.entries.delete(key);
    this.show(entry, null, '');
  }

  private trim(): void {
    let total = 0;
    for (const entry of this.entries.values()) total += sizeOf(entry);
    for (const [key, entry] of this.entries) {
      if (total <= limit) return;
      if (entry.holders) continue;
      total -= sizeOf(entry);
      this.drop(key, entry);
    }
  }

  /** Asks for what is due, and comes back when the next is. */
  private pump(): void {
    clearTimeout(this.timer);
    if (this.hidden) return;
    const now = Date.now();
    const due = new Map<string, Entry[]>();
    let next = Infinity;
    for (const entry of this.entries.values()) {
      const { account, jid } = entry;
      if (!entry.seen || !address.test(jid) || !this.connected.has(account))
        continue;
      if (this.asking.has(account) || this.older.has(account)) continue;
      if (entry.next > now) next = Math.min(next, entry.next);
      else due.set(account, [...(due.get(account) ?? []), entry]);
    }
    for (const [account, entries] of due)
      void this.ask(account, entries.slice(0, most));
    if (next < Infinity) this.timer = setTimeout(() => this.pump(), next - now);
  }

  private async ask(account: string, entries: Entry[]): Promise<void> {
    this.asking.add(account);
    let changed = false;
    try {
      const answer = await this.call(account, {
        command: 'profile-pictures',
        jids: entries.map(({ jid }) => jid),
      });
      const rows = new Map(
        list(record(answer)?.pictures).map((item) => {
          const row = record(item);
          return [text(row?.jid), row] as const;
        }),
      );
      for (const entry of entries) {
        const row = rows.get(entry.jid);
        const known = row?.state === 'kept' || row?.state === 'none';
        // A runtime from before the own picture takes the account for a stranger. That is asked again
        // only when it connects.
        const stranger =
          row?.reason === 'not-observed' && entry.jid === ownJid(account);
        entry.next =
          Date.now() +
          (row?.pending === true
            ? pendingWait
            : known
              ? knownWait
              : stranger
                ? Infinity
                : unknownWait);
        const data = (row?.state === 'kept' && text(row.data)) || '';
        // Nobody holds it any more, and it left.
        if (this.entries.get(`${account} ${entry.jid}`) !== entry) continue;
        if (data !== entry.data)
          changed = this.show(entry, data ? jpeg(data) : null, data) || changed;
      }
    } catch (error) {
      if (record(error)?.code === 'INVALID_ARGUMENT') this.older.add(account);
      for (const entry of entries) entry.next = Date.now() + unknownWait;
    }
    this.asking.delete(account);
    if (changed) this.tell();
    this.trim();
    this.pump();
  }
}

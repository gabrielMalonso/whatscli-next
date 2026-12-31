import type { BridgeEvent, MediaRequest, StickerRequest } from '../bridge.ts';
import type { Message } from '../conversation/message.ts';
import { record } from '../json.ts';
import { text } from '../list/rows.ts';
import { Listeners } from '../listeners.ts';

export type Show = MediaRequest['show'];
export type File =
  /** With the bytes that are here so far. */
  | { state: 'waiting'; arrived: number }
  | { state: 'ready'; url: string }
  /** A text or a PDF. It has no address, so nothing can open it as a page. */
  | { state: 'held'; blob: Blob }
  | Failed;
export type Failed = { state: 'failed'; code: string; reason: string };

type Request = MediaRequest | StickerRequest;

export type Source = {
  bring: (
    account: string,
    ticket: string,
    request: Request,
    onArrived: (bytes: number) => void,
  ) => Promise<Blob>;
  cancel: (ticket: string) => void;
  toUrl: (blob: Blob) => string;
  dropUrl: (url: string) => void;
};

type Entry = {
  request: Request;
  file: File;
  size: number;
  users: number;
  /** Names the transfer while it runs. */
  ticket: string | null;
};

/** The runtime allows three streams, and this app is not its only client. */
const atOnce = 2;
/** Large ones come one at a time, so there is always a place for photos and voices. */
const large: readonly Show[] = ['video', 'pdf', 'text'];
/** What a chat keeps in memory for coming back to it. */
const most = 32 * 1024 * 1024;

const waiting: File = { state: 'waiting', arrived: 0 };

export const requestOf = (message: Message): Omit<MediaRequest, 'show'> => ({
  jid: message.jid,
  messageId: message.id!,
  fromMe: message.fromMe,
  ...(message.participant && !message.fromMe
    ? { participant: message.participant }
    : {}),
});

export const failureOf = (error: unknown): Failed => ({
  state: 'failed',
  code: text(record(error)?.code) ?? 'UNKNOWN',
  reason: text(record(error)?.message) ?? '',
});

const lasting = ['MEDIA_GONE', 'MEDIA_TYPE', 'VIEW_ONCE'];
/** Whether asking again can still bring the file. */
export const canRetry = ({ code }: Failed): boolean => !lasting.includes(code);
/** Only the phone still has it. */
export const isExpired = ({ code }: Failed): boolean =>
  code === 'MEDIA_EXPIRED';
/** Why it did not come, in words. */
export const reasonOf = ({ code, reason }: Failed): string =>
  /^(MEDIA|SAVE|VIEW)_/.test(code) ? reason : 'Não foi possível baixar.';

/** Failures of the link to the runtime, not of the file. */
export const linkCodes = ['NOT_CONNECTED', 'NOT_RUNNING'];

/**
 * The files of one open chat, in memory only. A file comes while something on screen wants
 * it; one nobody wants any more is not brought, and leaves when the memory is needed.
 */
export class Files extends Listeners {
  /** The one used longest ago first. */
  private readonly entries = new Map<string, Entry>();
  private readonly source: Source;
  readonly account: string;
  private connected = false;
  private closed = false;
  private readonly limit: number;

  constructor(
    source: Source,
    account: string,
    connected: boolean,
    limit = most,
  ) {
    super();
    this.limit = limit;
    this.source = source;
    this.account = account;
    this.connected = connected;
  }

  /** Whether a file can come now. */
  get online(): boolean {
    return this.connected;
  }

  /** Null when nothing wanted it so far. */
  readonly get = (key: string): File | null =>
    this.entries.get(key)?.file ?? null;

  /** Brings the file, and keeps it until the returned function is called. */
  want(message: Message, show: Show): () => void {
    return this.wantAs(message.key, { ...requestOf(message), show });
  }

  /** The same for one that is of no message. */
  wantAs(key: string, request: Request): () => void {
    const entry: Entry = this.entries.get(key) ?? {
      request,
      file: waiting,
      size: 0,
      users: 0,
      ticket: null,
    };
    entry.users++;
    this.entries.delete(key);
    this.entries.set(key, entry);
    this.pump();
    let held = true;
    return () => {
      if (!held) return;
      held = false;
      entry.users--;
      // A redrawn row lets go and wants again at once: that must not stop a transfer.
      queueMicrotask(() => this.settle(key, entry));
    };
  }

  /** Tries a failed file again. Only a click may ask the phone for it. */
  retry(key: string, reupload: boolean): void {
    const entry = this.entries.get(key);
    if (entry?.file.state !== 'failed') return;
    entry.request = { ...entry.request, reupload };
    entry.file = waiting;
    this.pump();
    this.tell();
  }

  /** While the account is down nothing is asked, and only what is in use stays. */
  setConnected(connected: boolean): void {
    if (connected === this.connected) return;
    this.connected = connected;
    for (const [key, entry] of this.entries) {
      const { file } = entry;
      if (
        connected &&
        file.state === 'failed' &&
        linkCodes.includes(file.code)
      ) {
        entry.file = waiting;
        // The click that asked the phone was for that time only.
        entry.request = { ...entry.request, reupload: false };
      }
      if (!connected && !entry.users) this.drop(key, entry);
    }
    this.pump();
    this.tell();
  }

  /** Another chat is open. What is still in use, as an audio that plays, stays until it is not. */
  close(): void {
    this.closed = true;
    for (const [key, entry] of this.entries)
      if (!entry.users) this.drop(key, entry);
  }

  /** Nothing is here, nor on its way. */
  get empty(): boolean {
    return this.entries.size === 0;
  }

  private drop(key: string, entry: Entry): void {
    if (this.entries.get(key) === entry) this.entries.delete(key);
    this.stop(entry);
    if (entry.file.state === 'ready') this.source.dropUrl(entry.file.url);
    entry.file = waiting;
  }

  private stop(entry: Entry): void {
    if (entry.ticket !== null) this.source.cancel(entry.ticket);
    entry.ticket = null;
  }

  private settle(key: string, entry: Entry): void {
    if (entry.users || this.entries.get(key) !== entry) return;
    if (this.closed || !this.connected || entry.file.state === 'waiting')
      this.drop(key, entry);
    this.trim();
    this.pump();
  }

  private trim(): void {
    let total = 0;
    for (const { size } of this.entries.values()) total += size;
    for (const [key, entry] of this.entries) {
      if (total <= this.limit) return;
      if (entry.users || !entry.size) continue;
      total -= entry.size;
      this.drop(key, entry);
    }
  }

  private pump(): void {
    if (!this.connected) return;
    const entries = [...this.entries.values()];
    const coming = entries.filter(({ ticket }) => ticket !== null);
    let free = atOnce - coming.length;
    const isLarge = (entry: Entry) => large.includes(entry.request.show);
    let largeComing = coming.some(isLarge);
    for (const entry of entries) {
      if (free <= 0) return;
      if (!entry.users || entry.ticket !== null) continue;
      if (entry.file.state !== 'waiting') continue;
      if (isLarge(entry)) {
        if (largeComing) continue;
        largeComing = true;
      }
      free--;
      void this.bring(entry);
    }
  }

  private async bring(entry: Entry): Promise<void> {
    const ticket = crypto.randomUUID();
    entry.ticket = ticket;
    let file: File;
    let size = 0;
    try {
      const blob = await this.source.bring(
        this.account,
        ticket,
        entry.request,
        (arrived) => {
          if (entry.ticket !== ticket) return;
          entry.file = { state: 'waiting', arrived };
          this.tell();
        },
      );
      if (entry.ticket !== ticket) return;
      ({ size } = blob);
      file = ['text', 'pdf'].includes(entry.request.show ?? '')
        ? { state: 'held', blob }
        : { state: 'ready', url: this.source.toUrl(blob) };
    } catch (error) {
      if (entry.ticket !== ticket) return;
      file = failureOf(error);
    }
    entry.ticket = null;
    entry.size = size;
    entry.file = file;
    this.trim();
    this.pump();
    this.tell();
  }
}

/** One per account: another chat lets go of the files of the last one. */
export class OpenFiles {
  private readonly open = new Map<string, { chat: object; files: Files }>();
  /** Of chats that were left, while something of them is in use. */
  private leaving: Files[] = [];
  private readonly connected = new Set<string>();
  private readonly source: Source;
  private readonly limit: number | undefined;

  constructor(source: Source, limit?: number) {
    this.source = source;
    this.limit = limit;
  }

  /** Files leave with the connection, also in an account that is not on screen. */
  readonly receive = (event: BridgeEvent): void => {
    if (event.type === 'changed') return;
    const states = event.type === 'accounts' ? event.accounts : [event];
    for (const { account, status } of states) {
      const connected = status === 'connected';
      if (connected) this.connected.add(account);
      else this.connected.delete(account);
      this.open.get(account)?.files.setConnected(connected);
      for (const files of this.leaving)
        if (files.account === account) files.setConnected(connected);
    }
  };

  /** The address of a photo or sticker that is here already. It brings nothing, nor keeps it. */
  here(account: string, key: string): string | null {
    const file = this.open.get(account)?.files.get(key);
    return file?.state === 'ready' ? file.url : null;
  }

  of(account: string, chat: object): Files {
    const known = this.open.get(account);
    if (known?.chat === chat) return known.files;
    this.leaving = this.leaving.filter((files) => !files.empty);
    if (known) {
      known.files.close();
      this.leaving.push(known.files);
    }
    const files = new Files(
      this.source,
      account,
      this.connected.has(account),
      this.limit,
    );
    this.open.set(account, { chat, files });
    return files;
  }
}

import type { saveMedia } from '../bridge.ts';
import type { Message } from '../conversation/message.ts';
import { Listeners } from '../listeners.ts';
import { failureOf, requestOf } from './files.ts';
import type { Failed } from './files.ts';
import { inPlace, isPdf } from './look.ts';
import type { InPlace } from './look.ts';

export type Save =
  /** The system can be asking for a place. */
  | { state: 'choosing' }
  | { state: 'saving'; arrived: number }
  /** All here, and too late to cancel. */
  | { state: 'writing' }
  | { state: 'saved' }
  | Failed;

/** How one is asked for: see `Saves.start`. */
export type How = { reupload?: boolean; ask?: boolean; folder?: string | null };

/** How it ended. Null when it did not begin, was cancelled, or the person chose no place. */
export type Ended = { state: 'saved'; ticket: string } | Failed | null;

/** For how long it says that it is done, in milliseconds. */
const doneFor = 2000;

type Entry = { ticket: string; save: Save; ask: boolean };

/** How the name of a file of each type ends. */
const ends: Partial<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/3gpp': '3gp',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/aac': 'aac',
};

/** What is called by when it was sent, and how its name ends when nobody says it. */
const sent: Partial<Record<InPlace, [name: string, end: string]>> = {
  photo: ['Foto', 'jpg'],
  video: ['Vídeo', 'mp4'],
  audio: ['Áudio', 'ogg'],
};

/**
 * The name to suggest. A photo, a video or a voice message has none, so it takes when it was sent: two of them
 * do not take each other's place in a folder.
 */
export function saveNameOf(message: Message): string {
  const media = message.media!;
  if (media.fileName !== null) return media.fileName;
  const type = /^[^;\s]+/.exec(media.mimetype ?? '')?.[0].toLowerCase() ?? '';
  const kind = inPlace(message);
  const called = kind && sent[kind];
  if (!called) {
    const end = isPdf(media) ? 'pdf' : ends[type];
    return end ? `documento.${end}` : 'documento';
  }
  const [name, usual] = called;
  // The Swedish write 2026-12-29 16:34:12, and no system takes the colons.
  const when = message.timestamp
    ? ` ${new Date(message.timestamp * 1000).toLocaleString('sv-SE').replaceAll(':', '.')}`
    : '';
  return `${name}${when}.${ends[type] ?? usual}`;
}

/**
 * Files on their way to the folder of the downloads, or to a place the person chose. They go on when the person leaves the chat,
 * unlike the files that are only shown.
 */
export class Saves extends Listeners {
  private readonly entries = new Map<string, Entry>();
  private readonly save: typeof saveMedia;
  private readonly stop: (ticket: string) => void;

  constructor(save: typeof saveMedia, stop: (ticket: string) => void) {
    super();
    this.save = save;
    this.stop = stop;
  }

  readonly get = (account: string, message: Message): Save | null =>
    this.entries.get(keyOf(account, message))?.save ?? null;

  readonly isGoing = (account: string, message: Message): boolean => {
    const state = this.get(account, message)?.state;
    return !!state && state !== 'saved' && state !== 'failed';
  };

  /**
   * `reupload` lets the phone be asked for it, so only a click on that may say so. `ask` is to choose
   * the place, and what failed is tried again as it was. `folder` is of one among several,
   * whose place is known: the ticket of the folder that was chosen, or null for the downloads.
   */
  async start(
    account: string,
    message: Message,
    name: string,
    { reupload = false, ask = false, folder }: How = {},
  ): Promise<Ended> {
    // No button offers it. The runtime refuses it too.
    if (message.media?.viewOnce) return null;
    const key = keyOf(account, message);
    const before = this.entries.get(key);
    if (this.isGoing(account, message)) return null;
    const asks =
      folder === undefined &&
      (ask || (before?.save.state === 'failed' && before.ask));
    const ticket = crypto.randomUUID();
    const put = (save: Save | null) => {
      // Cancelled, and perhaps started again.
      if (this.entries.get(key)?.ticket !== ticket) return false;
      this.put(key, save && { ticket, save, ask: asks });
      return true;
    };
    this.put(key, { ticket, save: { state: 'choosing' }, ask: asks });
    try {
      const saved = await this.save(
        account,
        ticket,
        { ...requestOf(message), reupload },
        { name, ask: asks, folder: folder ?? null },
        (arrived) => {
          // It can come after the answer, which is the end.
          const state = this.entries.get(key)?.save.state;
          if (state !== 'choosing' && state !== 'saving') return;
          put(
            arrived === null
              ? { state: 'writing' }
              : { state: 'saving', arrived },
          );
        },
      );
      put(saved ? { state: 'saved' } : null);
      if (saved) setTimeout(() => put(null), doneFor);
      return saved ? { state: 'saved', ticket } : null;
    } catch (error) {
      const failed = failureOf(error);
      return put(failed) ? failed : null;
    }
  }

  cancel(account: string, message: Message): void {
    const key = keyOf(account, message);
    const entry = this.entries.get(key);
    if (entry?.save.state !== 'saving') return;
    this.stop(entry.ticket);
    this.put(key, null);
  }

  private put(key: string, entry: Entry | null): void {
    if (entry) this.entries.set(key, entry);
    else this.entries.delete(key);
    this.tell();
  }
}

/** Two accounts can have the same message, of a group they are both in. */
export const keyOf = (account: string, { key }: Message): string =>
  `${account} ${key}`;

import type { saveMedia } from '../bridge.ts';
import type { Message } from '../conversation/message.ts';
import { failureOf, requestOf } from './files.ts';
import type { Failed } from './files.ts';
import { inPlace, isPdf } from './look.ts';

export type Save =
  /** The system asks for a place. */
  | { state: 'choosing' }
  | { state: 'saving'; arrived: number }
  /** All here, and too late to cancel. */
  | { state: 'writing' }
  | { state: 'saved' }
  | Failed;

/** For how long it says that it is done, in milliseconds. */
const doneFor = 2000;

type Entry = { ticket: string; save: Save };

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
};

/**
 * The name to suggest. A photo or a video has none, so it takes when it was sent: two of them
 * do not take each other's place in a folder.
 */
export function saveNameOf(message: Message): string {
  const media = message.media!;
  if (media.fileName !== null) return media.fileName;
  const type = /^[^;\s]+/.exec(media.mimetype ?? '')?.[0].toLowerCase() ?? '';
  const kind = inPlace(message);
  if (kind !== 'photo' && kind !== 'video') {
    const end = isPdf(media) ? 'pdf' : ends[type];
    return end ? `documento.${end}` : 'documento';
  }
  const [name, usual] =
    kind === 'photo' ? (['Foto', 'jpg'] as const) : (['Vídeo', 'mp4'] as const);
  // The Swedish write 2026-12-29 16:34:12, and no system takes the colons.
  const sent = message.timestamp
    ? ` ${new Date(message.timestamp * 1000).toLocaleString('sv-SE').replaceAll(':', '.')}`
    : '';
  return `${name}${sent}.${ends[type] ?? usual}`;
}

/**
 * Files on their way to a place the person chose. They go on when the person leaves the chat,
 * unlike the files that are only shown.
 */
export class Saves {
  private readonly entries = new Map<string, Entry>();
  private readonly listeners = new Set<() => void>();
  private readonly save: typeof saveMedia;
  private readonly stop: (ticket: string) => void;

  constructor(save: typeof saveMedia, stop: (ticket: string) => void) {
    this.save = save;
    this.stop = stop;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly get = (account: string, message: Message): Save | null =>
    this.entries.get(keyOf(account, message))?.save ?? null;

  /** `reupload` lets the phone be asked for it, so only a click on that may say so. */
  async start(
    account: string,
    message: Message,
    name: string,
    reupload = false,
  ): Promise<void> {
    // No button offers it. The runtime refuses it too.
    if (message.media?.viewOnce) return;
    const key = keyOf(account, message);
    const now = this.entries.get(key)?.save.state;
    if (now && now !== 'saved' && now !== 'failed') return;
    const ticket = crypto.randomUUID();
    const put = (save: Save | null) => {
      // Cancelled, and perhaps started again.
      if (this.entries.get(key)?.ticket !== ticket) return;
      this.put(key, save && { ticket, save });
    };
    this.put(key, { ticket, save: { state: 'choosing' } });
    try {
      const saved = await this.save(
        account,
        ticket,
        { ...requestOf(message), reupload },
        name,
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
    } catch (error) {
      put(failureOf(error));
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
    for (const listener of this.listeners) listener();
  }
}

/** Two accounts can have the same message, of a group they are both in. */
export const keyOf = (account: string, { key }: Message): string =>
  `${account} ${key}`;

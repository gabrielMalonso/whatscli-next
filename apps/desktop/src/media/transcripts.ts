import type { Said, transcribe } from '../bridge.ts';
import type { Message } from '../conversation/message.ts';
import { failureOf, requestOf } from './files.ts';
import type { Failed } from './files.ts';
import { keyOf } from './saves.ts';

export type Transcript =
  | { state: 'waiting' }
  /** Whether it shows, and whether all of it does when it is long. */
  | { state: 'ready'; said: Said; open: boolean; whole: boolean }
  | Failed;

/** Whether only another key helps. */
const ofKey = ({ code }: Failed): boolean => code.startsWith('GROQ_KEY');

/** The same audio, asked again, would have the same end. */
const lasting = [
  'GROQ_FORMAT',
  'GROQ_TOO_LARGE',
  'MEDIA_GONE',
  'MEDIA_TYPE',
  'VIEW_ONCE',
];

/** Why there are no words, in one short sentence, and what can be done about it. */
export function told(failed: Failed): {
  reason: string;
  way: 'again' | 'settings' | null;
} {
  const { code, reason } = failed;
  // The sentences of others can be long, or say nothing to a person.
  const own = /^(GROQ|MEDIA|VIEW)_/.test(code) && reason;
  return {
    reason: own || 'Não foi possível transcrever.',
    way: ofKey(failed) ? 'settings' : lasting.includes(code) ? null : 'again',
  };
}

/**
 * The words of voice messages, for as long as the app runs. This is the only place that keeps
 * them, and it writes nothing to the disk.
 */
export class Transcripts {
  private readonly entries = new Map<string, Transcript>();
  private readonly listeners = new Set<() => void>();
  private readonly ask: typeof transcribe;

  constructor(ask: typeof transcribe) {
    this.ask = ask;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly get = (account: string, message: Message): Transcript | null =>
    this.entries.get(keyOf(account, message)) ?? null;

  /**
   * Only for a click: the audio leaves this computer, and each time costs money. False when
   * nothing left because there is no key yet.
   */
  async start(account: string, message: Message): Promise<boolean> {
    const key = keyOf(account, message);
    const now = this.entries.get(key)?.state;
    if (now === 'waiting' || now === 'ready') return true;
    this.put(key, { state: 'waiting' });
    try {
      const request = { ...requestOf(message), show: 'audio' as const };
      const said = await this.ask(account, crypto.randomUUID(), request);
      this.put(key, { state: 'ready', said, open: true, whole: false });
    } catch (error) {
      const failed = failureOf(error);
      const keyless = failed.code === 'GROQ_KEY_MISSING';
      this.put(key, keyless ? null : failed);
      return !keyless;
    }
    return true;
  }

  /** Opens or closes the words, or shows all of them or only the first lines. */
  turn(account: string, message: Message, what: 'open' | 'whole'): void {
    const key = keyOf(account, message);
    const now = this.entries.get(key);
    if (now?.state === 'ready') this.put(key, { ...now, [what]: !now[what] });
  }

  /** What Groq said of the last key says nothing of another one. */
  readonly keyChanged = (): void => {
    for (const [key, now] of this.entries)
      if (now.state === 'failed' && ofKey(now)) this.put(key, null);
  };

  private put(key: string, transcript: Transcript | null): void {
    if (transcript) this.entries.set(key, transcript);
    else this.entries.delete(key);
    for (const listener of this.listeners) listener();
  }
}

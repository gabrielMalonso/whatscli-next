import type { transcribe } from '../bridge.ts';
import type { Message } from '../conversation/message.ts';
import { failureOf, requestOf } from './files.ts';
import type { Failed } from './files.ts';
import { keyOf } from './saves.ts';

export type Transcript =
  { state: 'waiting' } | { state: 'ready'; words: string } | Failed;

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
      const words = await this.ask(account, crypto.randomUUID(), request);
      this.put(key, { state: 'ready', words });
    } catch (error) {
      const failed = failureOf(error);
      const keyless = failed.code === 'GROQ_KEY_MISSING';
      this.put(key, keyless ? null : failed);
      return !keyless;
    }
    return true;
  }

  private put(key: string, transcript: Transcript | null): void {
    if (transcript) this.entries.set(key, transcript);
    else this.entries.delete(key);
    for (const listener of this.listeners) listener();
  }
}

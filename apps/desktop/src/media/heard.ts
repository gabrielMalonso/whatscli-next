import type { Message } from '../conversation/message.ts';
import { keyOf } from './saves.ts';

/**
 * The only place that says which received voice messages were heard. What played here is kept in
 * memory only.
 */
export class Heard {
  private readonly here = new Set<string>();
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Null when nobody knows, and for an own one: playing it here says nothing of the other person. */
  readonly of = (account: string, message: Message): boolean | null =>
    message.fromMe
      ? null
      : this.here.has(keyOf(account, message)) || message.heard;

  /** It started to play here. */
  readonly add = (account: string, message: Message): void => {
    this.here.add(keyOf(account, message));
    for (const listener of this.listeners) listener();
  };
}

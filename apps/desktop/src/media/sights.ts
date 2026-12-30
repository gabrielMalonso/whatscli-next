import { Listeners } from '../listeners.ts';
import type { Message } from '../conversation/message.ts';
import { voiceAfter } from './look.ts';

/** What the player needs of the chat of its audio, also once that is not on screen. */
export type Chat = {
  /** Newest first. */
  messages: () => readonly Message[];
  /** What the chat calls itself, if it does. */
  title: () => string | null;
  /** Keeps what comes after a message known while it plays, and tells when it was deleted. */
  follow: (key: string, onGone: () => void) => () => void;
};

/** Whether the audio that is in the player has its message on screen. Without one, its line is elsewhere. */
export class Sights extends Listeners {
  private count = 0;
  /** The chat of the last one followed: what plays after it by itself is of the same one. */
  private last: Chat | null = null;

  readonly chat = (): Chat | null => this.last;

  /** What plays after a voice message. A chat that is opened again is another one, and knows more. */
  readonly after = (key: string): Message | null =>
    this.last && voiceAfter(this.last.messages(), key);

  enter(chat: Chat): void {
    if (chat === this.last) return;
    this.last = chat;
    this.tell();
  }

  readonly any = (): boolean => this.count > 0;

  /** Another chat can show it before the last one is gone. */
  add(by: 1 | -1): void {
    this.count += by;
    this.tell();
  }

  /** Follows a message from now on, until the returned function runs. */
  follow(element: HTMLElement, chat: Chat | null): () => void {
    if (chat) this.enter(chat);
    let seen = false;
    const see = (now: boolean) => {
      if (now === seen) return;
      seen = now;
      this.add(now ? 1 : -1);
    };
    const area = element.closest('.area');
    // The observer comes a frame later, and the line would show meanwhile where the audio starts.
    const { top, bottom } = element.getBoundingClientRect();
    const room = area?.getBoundingClientRect();
    see(!room || (bottom > room.top && top < room.bottom));
    const observer = new IntersectionObserver(
      (entries) => see(entries.at(-1)!.isIntersecting),
      { root: area },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      see(false);
    };
  }
}

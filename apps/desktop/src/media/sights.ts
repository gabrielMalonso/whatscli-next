import { Listeners } from '../listeners.ts';

/** Whether the audio that is in the player has its message on screen. Without one, its line is elsewhere. */
export class Sights extends Listeners {
  private count = 0;
  /** What the chat of the last one followed calls itself: what follows it by itself is of the same chat. */
  title: string | null = null;

  readonly any = (): boolean => this.count > 0;

  /** Another chat can show it before the last one is gone. */
  add(by: 1 | -1): void {
    this.count += by;
    this.tell();
  }

  /** Follows a message from now on, until the returned function runs. */
  follow(element: HTMLElement, title: string | null): () => void {
    this.title = title;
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

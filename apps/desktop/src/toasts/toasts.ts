import { Listeners } from '../listeners.ts';

/** How long what was done stays, and longer for whoever wants it undone. */
const doneMs = 2500;
export const longMs = 6000;

export type Kind = 'done' | 'warning' | 'error' | 'busy';

/** What a "Desfazer" is for. Another change of the same, or a new message, makes it old. */
export type About = {
  readonly what:
    'archived' | 'unread' | 'pinned' | 'snoozed' | 'starred' | 'sticker';
  /** Of the chat or of the messages, or the SHA-256 of the sticker. */
  readonly ids: readonly string[];
  /** The newest message of the chat that the person knew of, where that counts. */
  readonly incoming?: string | null | undefined;
};

type Action = {
  readonly label: string;
  readonly full?: string;
  readonly run: () => void;
};

export type Toast = {
  readonly id: number;
  /** Null for the app itself. */
  readonly account: string | null;
  readonly kind: Kind;
  readonly text: string;
  /** The chat, which is only said when another one has the same words. */
  readonly name?: string | undefined;
  readonly about?: About | undefined;
  readonly undo?: (() => void) | undefined;
  /** Another thing to do about it, once, in the place of "Desfazer". `full` is its whole name. */
  readonly action?: Action | undefined;
  /** Has words that the person wrote and are nowhere else, so they can be selected. */
  readonly quotes?: boolean | undefined;
};
type Said = Omit<Toast, 'id'>;

const isSame = (one: Said, other: Said): boolean =>
  one.account === other.account &&
  one.kind === other.kind &&
  one.text === other.text &&
  one.name === other.name;

/** What is left of the time of one, and since when it counts. */
type Clock = {
  left: number;
  since: number;
  timer: ReturnType<typeof setTimeout> | undefined;
};

/**
 * What the app says at its foot, of every account, the last one last. What was done passes by
 * itself, and its time stops while `pause` says so. A problem stays until the person closes it.
 */
export class Toasts extends Listeners {
  private toasts: readonly Toast[] = [];
  private readonly clocks = new Map<number, Clock>();
  private paused = false;
  private count = 0;

  readonly snapshot = (): readonly Toast[] => this.toasts;

  private set(toasts: readonly Toast[]): void {
    if (toasts.length === this.toasts.length) {
      if (toasts.every((toast, at) => toast === this.toasts[at])) return;
    }
    this.toasts = toasts;
    for (const [id, { timer }] of this.clocks) {
      if (toasts.some((toast) => toast.id === id)) continue;
      clearTimeout(timer);
      this.clocks.delete(id);
    }
    this.tell();
  }

  /**
   * Says it for so many ms, or until it is closed. The same words again are the same toast, which
   * comes to the front, but not with something to do, which is of one only. That can be done once. Returns what takes the words back, when they
   * turn out not to be so.
   */
  say(said: Said, passes: number | null = null): () => void {
    const { undo, action } = said;
    const same =
      undo || action ? undefined : this.toasts.find((one) => isSame(one, said));
    const id = same?.id ?? ++this.count;
    const toast: Toast = {
      ...said,
      id,
      undo: undo && (() => this.end(toast, undo)),
      action: action && {
        ...action,
        run: () => this.end(toast, action.run),
      },
    };
    clearTimeout(this.clocks.get(id)?.timer);
    this.clocks.delete(id);
    if (passes !== null) {
      const clock = { left: passes, since: 0, timer: undefined };
      this.clocks.set(id, clock);
      if (!this.paused) this.run(id, clock);
    }
    this.set([...this.toasts.filter((one) => one !== same), toast]);
    return () => this.end(toast);
  }

  /**
   * Says how something goes, which can be stopped once, and stays where it is as its words change.
   * Nothing brings it back once it is closed.
   */
  follow(
    account: string,
    text: string,
    stop: Action,
  ): { tell: (text: string) => void; end: () => void } {
    const run = () => this.end(toast, stop.run);
    const id = ++this.count;
    let toast: Toast = {
      id,
      account,
      kind: 'busy',
      text,
      action: { ...stop, run },
    };
    this.set([...this.toasts, toast]);
    return {
      tell: (text) => {
        const before = toast;
        toast = { ...before, text };
        this.set(this.toasts.map((one) => (one === before ? toast : one)));
      },
      end: () => this.end(toast),
    };
  }

  /** Not one that took its place, and nothing twice. */
  private end(toast: Toast, then?: () => void): void {
    if (!this.toasts.includes(toast)) return;
    this.close(toast.id);
    then?.();
  }

  readonly close = (id: number): void => this.drop((toast) => toast.id === id);

  drop(isOver: (toast: Toast) => boolean): void {
    this.set(this.toasts.filter((toast) => !isOver(toast)));
  }

  private run(id: number, clock: Clock): void {
    clock.since = Date.now();
    clock.timer = setTimeout(() => this.close(id), clock.left);
  }

  /** While someone can be reading them, or is away. Then each goes on with the time it had left. */
  pause(paused: boolean): void {
    if (paused === this.paused) return;
    this.paused = paused;
    for (const [id, clock] of this.clocks)
      if (paused) {
        clearTimeout(clock.timer);
        // The clock of the computer can be set back.
        clock.left -= Math.max(0, Date.now() - clock.since);
      } else this.run(id, clock);
  }

  /** What was done, which passes by itself. */
  done(said: Omit<Said, 'kind'>): () => void {
    const passes = said.undo || said.action ? longMs : doneMs;
    return this.say({ ...said, kind: 'done' }, passes);
  }
}

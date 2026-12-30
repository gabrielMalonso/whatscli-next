/** How long the mouse rests on a chat before it opens, and before what it shows is read. */
export const openMs = 600;
export const readMs = 300;
/** With one open, another row takes its place almost at once, but not each one on the way. */
export const switchMs = 80;
/** For the mouse to get from the row to what it opened. */
export const leaveMs = 160;
/** What comes later than this opens nothing: the person is no longer waiting for it. */
export const patienceMs = 1000;
/** A hand is never quite still. */
const stillPx = 6;

type Spot = { x: number; y: number };
export type By = 'mouse' | 'keys';
export type Peeked<Shows> = { key: string; by: By; shows: Shows };
type Wanted<Shows> = {
  key: string;
  by: By;
  /** It waited enough, and opens as soon as it has something to show. */
  due: boolean;
  /** Null when there is nothing, and undefined until that is known. */
  shows: Shows | null | undefined;
};

type Source<Shows> = {
  /** What is already here, null when there is nothing to show, or undefined when it has to be read. */
  known: (key: string) => Shows | null | undefined;
  bring: (key: string) => Promise<Shows | null>;
  /** Whether it can open now: nothing is over the list, and the chat is still there. */
  allowed: (key: string, by: By) => boolean;
};

/**
 * When a chat of the list is looked at without being opened, and when that ends. It only reads,
 * through `Source`, and knows nothing of how it is drawn.
 */
export class Peek<Shows> {
  private view: Peeked<Shows> | null = null;
  private wanted: Wanted<Shows> | null = null;
  /** The chat under the mouse, and where the mouse began to rest. */
  private at: string | null = null;
  private spot: Spot = { x: 0, y: 0 };
  /** The mouse was pressed on it: nothing opens there until it goes elsewhere. */
  private quiet: string | null = null;
  /** Where that was, until the hand moves: other rows can come under it meanwhile. */
  private pressed: Spot | null = null;
  private waiting: ReturnType<typeof setTimeout> | undefined;
  private leaving: ReturnType<typeof setTimeout> | undefined;
  /** One more for each time that what is open is read again. */
  private turn = 0;
  private readonly source: Source<Shows>;
  private readonly listeners = new Set<() => void>();

  constructor(source: Source<Shows>) {
    this.source = source;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly snapshot = (): Peeked<Shows> | null => this.view;

  /** What opened it, or is about to. */
  get opening(): By | null {
    return (this.wanted ?? this.view)?.by ?? null;
  }

  /** The mouse moved over the list: over this chat, or over something else. */
  over(key: string | null, spot: Spot): void {
    this.at = key;
    if (key !== this.quiet) this.quiet = null;
    if (this.pressed && !isNear(spot, this.pressed)) this.pressed = null;
    if (key === null || key === this.quiet || this.pressed) return this.leave();
    const open = this.view?.by === 'mouse';
    this.stay();
    if (open && this.view!.key === key) return this.forget('mouse');
    const { wanted } = this;
    if (
      wanted?.by === 'mouse' &&
      wanted.key === key &&
      (open || wanted.due || isNear(spot, this.spot))
    )
      return;
    this.spot = spot;
    this.want(key, 'mouse', open ? switchMs : openMs);
  }

  /** The mouse left the chats. What it opened waits a moment for it. */
  leave(): void {
    this.forget('mouse');
    if (this.view?.by === 'mouse')
      this.leaving ??= setTimeout(() => this.stop(), leaveMs);
  }

  /** The mouse is on what is open. */
  hold(): void {
    this.at = null;
    this.stay();
    this.forget('mouse');
  }

  /** A button of the mouse went down. */
  press(spot: Spot): void {
    this.quiet = this.at;
    this.pressed = spot;
    this.stop();
  }

  /** The key that opens it for a chat, and closes it. */
  toggle(key: string): void {
    if (this.view?.by === 'keys' && this.view.key === key) this.stop();
    else this.want(key, 'keys', 0);
  }

  /** The arrows went to another chat. */
  follow(key: string): void {
    const now = this.wanted ?? this.view;
    if (now?.by === 'keys' && now.key !== key) this.want(key, 'keys', 0);
  }

  /** Closes it, and what was about to open does not. */
  stop(): void {
    this.forget();
    this.stay();
    this.show(null);
  }

  /** What it shows can be another thing by now. The old one stays until the new one is here. */
  refresh(): void {
    const { view } = this;
    if (!view) return;
    const turn = ++this.turn;
    this.source.bring(view.key).then(
      (shows) => {
        if (turn !== this.turn || this.view?.key !== view.key) return;
        if (shows === null) this.stop();
        else this.show({ ...this.view, shows });
      },
      // It stays as it was. The next change tries again.
      () => {},
    );
  }

  private show(view: Peeked<Shows> | null): void {
    if (view === this.view) return;
    this.view = view;
    for (const listener of this.listeners) listener();
  }

  /** The mouse is not leaving any more. */
  private stay(): void {
    clearTimeout(this.leaving);
    this.leaving = undefined;
  }

  private forget(by?: By): void {
    if (by && this.wanted?.by !== by) return;
    clearTimeout(this.waiting);
    this.wanted = null;
  }

  private want(key: string, by: By, ms: number): void {
    this.forget();
    const wanted: Wanted<Shows> = { key, by, due: false, shows: undefined };
    this.wanted = wanted;
    const first = Math.min(ms, readMs);
    const read = () => {
      this.bring(wanted);
      if (ms > first)
        this.waiting = setTimeout(() => this.due(wanted), ms - first);
      else this.due(wanted);
    };
    if (first) this.waiting = setTimeout(read, first);
    else read();
  }

  private bring(wanted: Wanted<Shows>): void {
    const here = (shows: Shows | null) => {
      if (this.wanted !== wanted) return;
      wanted.shows = shows;
      if (wanted.due) this.open(wanted, shows);
    };
    wanted.shows = this.source.known(wanted.key);
    if (wanted.shows === undefined)
      this.source.bring(wanted.key).then(here, () => here(null));
  }

  private due(wanted: Wanted<Shows>): void {
    wanted.due = true;
    if (wanted.shows !== undefined) this.open(wanted, wanted.shows);
    else this.waiting = setTimeout(() => this.stop(), patienceMs);
  }

  private open({ key, by }: Wanted<Shows>, shows: Shows | null): void {
    // What was open is of another chat, so it goes also when this one has nothing.
    if (shows === null || !this.source.allowed(key, by)) return this.stop();
    this.forget();
    this.stay();
    this.turn++;
    this.show({ key, by, shows });
    // Something changed while it was on its way.
    if (this.source.known(key) === undefined) this.refresh();
  }
}

const isNear = (one: Spot, other: Spot): boolean =>
  Math.hypot(one.x - other.x, one.y - other.y) <= stillPx;

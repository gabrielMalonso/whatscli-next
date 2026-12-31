import { Component, createContext, createRef } from 'react';
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { opens } from '../actions/Floating.tsx';
import { Icon } from '../list/icons.tsx';
import { arrive, glide } from './arrive.ts';
import { DayOnTop, firstOf } from './day.ts';
import type { Place, Side, Target } from './history.ts';
import type { Item } from './message.ts';
import { unfold } from './unfold.ts';
import type { Unfolding } from './unfold.ts';
import {
  extendDown,
  extendUp,
  most,
  rangeOf,
  survivor,
  windowAround,
} from './window.ts';
import type { Window } from './window.ts';

type Props = {
  items: readonly Item[];
  /** The row to bring to the middle, once, when it changes. */
  target: Target | null;
  hasOlder: boolean;
  /** Others come after the last row, which is not the end of the conversation. */
  hasNewer: boolean;
  /** The newest row of the conversation. */
  newest: string | null;
  /** Above the oldest row. */
  top: ReactNode;
  row: (item: Item) => ReactNode;
  onMore: (side: Side) => void;
  /** The person goes to the end, which can be away from these rows. */
  onEnd: () => void;
  /** A click on a date. Null when nobody can say which days there are. */
  onDates: ((dates: Dates) => void) | null;
  /** Where to start, or null for the end. */
  place: Place | null;
  /** Where the person is, or null at the end of the conversation. */
  onPlace: (place: Place | null) => void;
  /** The rows in the document changed. */
  onRows: (items: readonly Item[]) => void;
};
/** The date that was clicked, and the one in the middle that is on top, if any. */
export type Dates = { opener: HTMLElement; day: Element | undefined };
type State = Window & {
  /** The rows of the last drawing, to find who was near one that is gone. */
  items: readonly Item[];
  hasNewer: boolean;
  target: Target | null;
  /** The newest row when the person left the end; null while there. */
  leftAt: string | null;
};
type Anchor = Pick<Place, 'key' | 'bottom'>;

/** What a click keeps in its place while its row changes of height. */
type Held = {
  element: Element;
  top: number;
  /** Whether what opens under it is brought to the screen, with a movement. */
  reveal: boolean;
  /** How high its bubble was, as it was seen. */
  tall: number;
  /** How far from its place it was seen, once what opened was brought to the screen. */
  by: number;
  /** Where the scroll and the sizes of the area were left. Any other scroll is of the person. */
  scroll: number;
  area: string;
};

/**
 * Said by a click that changes the height of its row, before it does: the element stays where it
 * is on screen, also at the end of the conversation, until the person scrolls or messages change.
 */
export const HoldContext = createContext<
  (element: Element, reveal?: boolean) => void
>(() => {});

/** Closer than this to the end is at the end. */
const nearEnd = 8;

/**
 * Keeps a part of the rows in the document, and what the person is reading in place while
 * rows load, arrive or change. WebKit has no scroll anchoring of its own. At the end, it
 * follows new messages instead.
 */
export class Scroller extends Component<Props, State> {
  override state: State = {
    items: this.props.items,
    hasNewer: this.props.hasNewer,
    first: this.props.place?.first ?? null,
    last: this.props.place?.last ?? null,
    target: null,
    leftAt: this.props.place?.leftAt ?? null,
  };
  private readonly area = createRef<HTMLDivElement>();
  private readonly list = createRef<HTMLOListElement>();
  private readonly label = createRef<HTMLButtonElement>();
  private readonly day = new DayOnTop();
  /**
   * The person scrolled, or a size changed. A scroll can be told before the change of size
   * that came with it, so sizes come first: the place moved, not the person.
   */
  private readonly check = (): void => {
    const same = () => this.sizesNow() === this.arranged;
    const { scrollTop } = this.area.current!;
    const scrolled = this.held?.scroll !== scrollTop;
    // Nothing is measured while it moves. Anything else that happens is the end of it.
    if (this.unfolding && same() && !scrolled) return;
    // Where the scroller itself puts the rows is noted, and what changes of size is not the person.
    if (scrolled && scrollTop !== this.scroll && same())
      this.day.wake(this.label.current!);
    this.rest();
    if (!same()) this.restore(this.anchor ?? this.leftNow());
    else if (scrolled) this.held = null;
    this.settle();
    this.unfold();
  };
  private readonly sizes = new ResizeObserver(this.check);
  /** Where the person is, or null at the end. */
  private anchor: Anchor | null = this.props.place;
  private arranged = '';
  /** Where the scroll was left, and the end of it then. */
  private scroll = 0;
  private end = 0;
  private held: Held | null = null;
  private unfolding: Unfolding | null = null;
  /** The newest row of the last drawing, and where it was, when it is not the newest any more. */
  private newest: { key: string; top: number } | null = null;
  /** Where the row of a new target was in the last drawing. */
  private targetTop = 0;

  static getDerivedStateFromProps(
    { items, target, hasNewer, newest }: Props,
    state: State,
  ): Partial<State> | null {
    const near = (key: string | null) => survivor(state.items, items, key);
    const kept =
      items === state.items
        ? null
        : {
            items,
            hasNewer,
            first: near(state.first),
            last: near(
              // What comes after the last row then is not at the end, where all is drawn.
              state.last ??
                ((state.hasNewer && state.items.at(-1)?.key) || null),
            ),
            leftAt: near(state.leftAt),
          };
    if (target === state.target) return kept;
    const index = items.findIndex(({ key }) => key === target?.key);
    return index < 0
      ? { ...kept, target: null }
      : {
          ...kept,
          ...windowAround(items, index),
          target,
          leftAt: (kept ?? state).leftAt ?? newest,
        };
  }

  override componentDidMount(): void {
    this.sizes.observe(this.area.current!);
    this.sizes.observe(this.list.current!);
    this.arrange(this.anchor, this.state.target !== null);
  }

  override componentWillUnmount(): void {
    this.rest();
    this.day.sleep(this.label.current!);
    this.sizes.disconnect();
  }

  override getSnapshotBeforeUpdate(
    { items }: Props,
    before: State,
  ): Anchor | null {
    const { target } = this.state;
    if (target?.glides && target !== before.target)
      this.targetTop = this.whereIs(target.key);
    const key = items.at(-1)?.key;
    const row =
      key !== undefined && key !== this.props.items.at(-1)?.key
        ? this.rowOf(key)
        : undefined;
    this.newest = row
      ? { key: key!, top: row.getBoundingClientRect().top }
      : null;
    // A new size can draw again before `check` hears of it. The rows moved then, not the person.
    const sized = this.sizesNow() !== this.arranged || this.unfolding !== null;
    if (this.state.leftAt !== null) return sized ? this.anchor : this.find();
    // And anything else can, before `check` hears that the person left the end.
    const { scrollHeight, scrollTop, clientHeight } = this.area.current!;
    const left = scrollHeight - scrollTop - clientHeight > nearEnd;
    return left && !sized && before.leftAt === null ? this.find() : null;
  }

  override componentDidUpdate(
    props: Props,
    before: State,
    anchor: Anchor | null,
  ): void {
    const { target } = this.state;
    const changed =
      props.items !== this.props.items || target !== before.target;
    // Only what the scroller knows of itself, such as that the end is no longer on screen.
    if (this.unfolding && !changed && this.sizesNow() === this.arranged) return;
    this.rest();
    if (changed) this.held = null;
    const goes = target !== null && target !== before.target;
    const left = anchor !== null && this.state.leftAt === null;
    this.arrange(anchor, goes);
    // What came with this drawing came after the person left.
    if (left) this.setState({ leftAt: before.items.at(-1)?.key ?? null });
    if (goes && target.glides)
      glide(this.area.current!, this.targetTop - this.whereIs(target.key));
    const { newest } = this;
    const last = newest && this.rowOf(newest.key);
    if (last && this.state.leftAt === null && !left)
      arrive(
        this.area.current!,
        last,
        before.leftAt === null ? newest.top : null,
      );
  }

  private arrange(anchor: Anchor | null, toTarget: boolean): void {
    if (toTarget) {
      const area = this.area.current!;
      const { key, land } = this.state.target!;
      const row = this.rowOf(key);
      if (row && land) {
        const label = this.label.current!;
        // At once, because it would be over the date that lights.
        label.classList.add('at-once');
        this.day.sleep(label);
        land(row, area, label);
      } else if (row) {
        const { top, height } = row.getBoundingClientRect();
        const middle = area.getBoundingClientRect().top + area.clientHeight / 2;
        area.scrollTop +=
          top + Math.min(height, area.clientHeight) / 2 - middle;
      }
    } else this.restore(anchor);
    this.settle();
    const { items } = this.props;
    this.props.onRows(items.slice(...rangeOf(items, this.state)));
  }

  private sizesNow(): string {
    const area = this.area.current!;
    const list = this.list.current!;
    return [area.clientWidth, area.clientHeight, list.offsetHeight].join();
  }

  private rowOf(key: string): HTMLElement | undefined {
    const rows = this.list.current!.children as HTMLCollectionOf<HTMLElement>;
    return [...rows].find((row) => row.dataset.key === key);
  }

  /** The top of a row in the window, or only on which side of the screen it is. */
  private whereIs(key: string): number {
    const row = this.rowOf(key);
    if (row) return row.getBoundingClientRect().top;
    const { items } = this.props;
    const at = (wanted?: string) =>
      items.findIndex(({ key }) => key === wanted);
    const now = at(this.find()?.key);
    // With nothing of what was there, it is a day before all of it.
    return now < 0 || at(key) < now ? -Infinity : Infinity;
  }

  /** The first row whose lower edge is on screen. */
  private find(): Anchor | null {
    const rows = this.list.current!.children as HTMLCollectionOf<HTMLElement>;
    const top = this.area.current!.getBoundingClientRect().top;
    if (!rows.length) return null;
    const bottomOf = (row: Element) => row.getBoundingClientRect().bottom - top;
    const first = firstOf(rows, (row) => bottomOf(row) > 0);
    const row = rows[Math.min(first, rows.length - 1)]!;
    return { key: row.dataset.key!, bottom: bottomOf(row) };
  }

  /** From the area, which can be on its way: see arrive.ts. */
  private topOf(element: Element): number {
    return (
      element.getBoundingClientRect().top -
      this.area.current!.getBoundingClientRect().top
    );
  }

  readonly hold = (element: Element, reveal = false): void => {
    const area = this.area.current!;
    const [top, tall] = [this.topOf(element), tallOf(element)];
    // Halfway, it goes on from where it is seen, also when nothing changes of height now.
    this.rest();
    area.scrollTop += this.topOf(element) - top;
    this.held = {
      element,
      top,
      reveal,
      tall,
      by: 0,
      scroll: area.scrollTop,
      area: areaSize(area),
    };
  };

  /** Everything in its place. */
  private rest(): void {
    this.unfolding?.end();
    this.unfolding = null;
  }

  /** Once all is in its place and noted, what a click opened or closed goes there. */
  private unfold(): void {
    const { held } = this;
    const row = held?.element.closest<HTMLElement>('[data-key]');
    const bubble = held?.element.closest<HTMLElement>('.bubble');
    if (!held?.reveal || !row || !bubble) return;
    const { tall, by } = held;
    held.tall = tallOf(held.element);
    held.by = 0;
    const area = this.area.current!.getBoundingClientRect();
    this.unfolding = unfold(row, bubble, { tall, by }, area, () => {
      this.unfolding = null;
      // Something in the row can be new, which its fixed height hid.
      this.check();
    });
  }

  /** Puts what is held back in its place. False when nothing is. */
  private keepHeld(): boolean {
    const area = this.area.current!;
    const { held } = this;
    if (
      (held && this.leaves(held.scroll)) ||
      !held?.element.isConnected ||
      held.area !== areaSize(area)
    ) {
      this.held = null;
      return false;
    }
    const topNow = () => this.topOf(held.element);
    const { top: seen } = held;
    area.scrollTop += topNow() - held.top;
    const row = held.element.closest('[data-key]');
    if (held.reveal && row) {
      const box = area.getBoundingClientRect();
      const { top, bottom } = row.getBoundingClientRect();
      // After the last one, the space at the end too, or it would not be the end.
      const under = row.nextElementSibling
        ? bottom - box.bottom
        : area.scrollHeight - area.scrollTop - area.clientHeight;
      if (under > 0)
        area.scrollTop += Math.min(under, Math.max(0, top - box.top));
      held.top = topNow();
    }
    held.by = seen - topNow();
    held.scroll = area.scrollTop;
    return true;
  }

  /**
   * Whether the person scrolled from there and nobody told it yet. What got shorter scrolls too,
   * but only to the end.
   */
  private leaves(from: number): boolean {
    const { scrollTop, scrollHeight, clientHeight } = this.area.current!;
    return scrollTop !== from && scrollHeight - scrollTop - clientHeight > 1;
  }

  /** Where the person went from the end, in the same moment as a row got another height. */
  private leftNow(): Anchor | null {
    const area = this.area.current!;
    // Another size of the window, or a zoom, scrolls by itself.
    const rowOnly = this.arranged.startsWith(`${areaSize(area)},`);
    // Not who was still coming to the end, or past it, as a Mac goes for a moment.
    const left = this.end - area.scrollTop > nearEnd;
    return rowOnly && left && this.leaves(this.scroll) ? this.find() : null;
  }

  private restore(anchor: Anchor | null): void {
    if (this.keepHeld()) return;
    const area = this.area.current!;
    if (this.state.leftAt === null && !anchor) {
      area.scrollTop = area.scrollHeight;
      return;
    }
    const row = anchor && this.rowOf(anchor.key);
    if (!row) return;
    const { bottom } = row.getBoundingClientRect();
    const moved = bottom - area.getBoundingClientRect().top - anchor.bottom;
    if (Math.abs(moved) >= 1) area.scrollTop += moved;
  }

  /** Notes where the person is, and brings more rows when an end is near. */
  private readonly settle = (): void => {
    const area = this.area.current!;
    const { items, hasOlder, hasNewer, newest, onMore, onPlace } = this.props;
    this.arranged = this.sizesNow();
    this.scroll = area.scrollTop;
    this.end = area.scrollHeight - area.clientHeight;
    const [start, end] = rangeOf(items, this.state);
    const above = area.scrollTop;
    const below = area.scrollHeight - above - area.clientHeight;
    const atEnd = !hasNewer && end === items.length && below <= nearEnd;
    this.anchor = atEnd ? null : this.find();
    const { first, last, leftAt } = this.state;
    onPlace(this.anchor && { first, last, leftAt, ...this.anchor });
    this.day.place(
      area,
      this.label.current!,
      () => items.slice(0, start).findLast(({ day }) => day)?.day,
    );
    if (atEnd !== (this.state.leftAt === null))
      this.setState(
        atEnd
          ? // Selected text stays in the document.
            (state) => ({
              leftAt: null,
              first: selecting(area) ? state.first : null,
            })
          : {
              leftAt: newest,
              first: items[start]?.key ?? null,
            },
      );
    else if (atEnd && end - start > most && !selecting(area))
      this.setState({ first: null });
    if (above < area.clientHeight) {
      if (start > 0)
        this.setState((state) => extendUp(items, state, selecting(area)));
      else if (hasOlder) onMore('hasOlder');
    }
    if (below < area.clientHeight) {
      if (end < items.length)
        this.setState((state) => extendDown(items, state, selecting(area)));
      else if (hasNewer) onMore('hasNewer');
    }
  };

  readonly toEnd = (): void => {
    this.rest();
    this.held = null;
    this.setState({ first: null, last: null, leftAt: null });
    this.props.onEnd();
  };

  private readonly openDates = ({ target }: MouseEvent): void => {
    const opener = (target as Element).closest<HTMLElement>('.day');
    if (opener) this.props.onDates?.({ opener, day: this.day.day });
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'End') return;
    event.preventDefault();
    this.toEnd();
  };

  override render(): ReactNode {
    const { items, row, top, newest, onDates } = this.props;
    const { leftAt } = this.state;
    const [start, end] = rangeOf(items, this.state);
    const arrived = newest !== leftAt;
    const toEnd = arrived ? 'Novas mensagens' : 'Mais recentes';
    return (
      <div
        className={`history pattern ${onDates ? 'dated' : ''}`}
        onClick={this.openDates}
      >
        {/* Each day is among the messages too, where a screen reader finds it. Before them, as Tab goes. */}
        <button
          ref={this.label}
          type="button"
          className="day on-top"
          disabled={!onDates}
          aria-hidden={!onDates}
          title="Ir para uma data"
          {...opens('dialog')}
          onFocus={({ currentTarget }) => {
            this.day.wake(currentTarget);
            this.settle();
          }}
          // It is over the messages, which still scroll.
          onWheel={({ deltaY }) => (this.area.current!.scrollTop += deltaY)}
        >
          <span />
          <Icon name="menu" />
        </button>
        <div
          ref={this.area}
          className="area"
          tabIndex={0}
          role="region"
          aria-label="Mensagens"
          onScroll={this.check}
          onKeyDown={this.onKeyDown}
        >
          {start === 0 && top}
          <ol ref={this.list} className="entries">
            <HoldContext value={this.hold}>
              {items.slice(start, end).map(row)}
            </HoldContext>
          </ol>
        </div>
        {leftAt !== null && (
          <button
            type="button"
            className="to-end only-icon"
            aria-label={toEnd}
            title={toEnd}
            onClick={this.toEnd}
          >
            <Icon name="down" />
            {arrived && <span className="mark" />}
          </button>
        )}
      </div>
    );
  }
}

const tallOf = (element: Element): number =>
  element.closest('.bubble')?.getBoundingClientRect().height ?? 0;

const areaSize = ({ clientWidth, clientHeight }: HTMLElement): string =>
  `${clientWidth},${clientHeight}`;

/** Whether the person has text selected here. Removing its rows would lose it. */
function selecting(area: HTMLElement): boolean {
  const selection = document.getSelection();
  return (
    selection !== null &&
    !selection.isCollapsed &&
    selection.containsNode(area, true)
  );
}

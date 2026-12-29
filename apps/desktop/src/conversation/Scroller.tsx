import { Component, createRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { Icon } from '../list/icons.tsx';
import type { Place, Target } from './history.ts';
import type { Item } from './message.ts';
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
  /** Above the oldest row. */
  top: ReactNode;
  row: (item: Item) => ReactNode;
  onOlder: () => void;
  /** Where to start, or null for the end. */
  place: Place | null;
  /** Where the person is, or null at the end of the conversation. */
  onPlace: (place: Place | null) => void;
  /** Something covers it. */
  behind: boolean;
  /** The rows in the document changed. */
  onRows: (items: readonly Item[]) => void;
};
type State = Window & {
  /** The rows of the last drawing, to find who was near one that is gone. */
  items: readonly Item[];
  target: Target | null;
  /** The newest row when the person left the end; null while there. */
  leftAt: string | null;
};
type Anchor = Pick<Place, 'key' | 'bottom'>;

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
    first: this.props.place?.first ?? null,
    last: this.props.place?.last ?? null,
    target: null,
    leftAt: this.props.place?.leftAt ?? null,
  };
  private readonly area = createRef<HTMLDivElement>();
  private readonly list = createRef<HTMLOListElement>();
  /**
   * The person scrolled, or a size changed. A scroll can be told before the change of size
   * that came with it, so sizes come first: the place moved, not the person.
   */
  private readonly check = (): void => {
    if (this.sizesNow() !== this.arranged) this.restore(this.anchor);
    this.settle();
  };
  private readonly sizes = new ResizeObserver(this.check);
  /** Where the person is, or null at the end. */
  private anchor: Anchor | null = this.props.place;
  private arranged = '';

  static getDerivedStateFromProps(
    { items, target }: Props,
    state: State,
  ): Partial<State> | null {
    const near = (key: string | null) => survivor(state.items, items, key);
    const kept =
      items === state.items
        ? null
        : {
            items,
            first: near(state.first),
            last: near(state.last),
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
          leftAt: (kept ?? state).leftAt ?? items.at(-1)!.key,
        };
  }

  override componentDidMount(): void {
    this.sizes.observe(this.area.current!);
    this.sizes.observe(this.list.current!);
    this.arrange(this.anchor, this.state.target !== null);
  }

  override componentWillUnmount(): void {
    this.sizes.disconnect();
  }

  override getSnapshotBeforeUpdate(): Anchor | null {
    if (this.state.leftAt === null) return null;
    // A new size can draw again before `check` hears of it. The rows moved then, not the person.
    return this.sizesNow() === this.arranged ? this.find() : this.anchor;
  }

  override componentDidUpdate(
    _props: Props,
    before: State,
    anchor: Anchor | null,
  ): void {
    const { target } = this.state;
    this.arrange(anchor, target !== null && target !== before.target);
  }

  private arrange(anchor: Anchor | null, toTarget: boolean): void {
    if (toTarget) {
      const area = this.area.current!;
      const row = this.rowOf(this.state.target!.key);
      if (row) {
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
    return Array.prototype.find.call(rows, (row) => row.dataset.key === key);
  }

  /** The first row whose lower edge is on screen. */
  private find(): Anchor | null {
    const rows = this.list.current!.children as HTMLCollectionOf<HTMLElement>;
    const top = this.area.current!.getBoundingClientRect().top;
    const bottom = (index: number) =>
      rows[index]!.getBoundingClientRect().bottom - top;
    let from = 0;
    let to = rows.length - 1;
    if (to < 0) return null;
    while (from < to) {
      const middle = (from + to) >> 1;
      if (bottom(middle) > 0) to = middle;
      else from = middle + 1;
    }
    return { key: rows[from]!.dataset.key!, bottom: bottom(from) };
  }

  private restore(anchor: Anchor | null): void {
    const area = this.area.current!;
    if (this.state.leftAt === null) {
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
    const { items, hasOlder, onOlder, onPlace } = this.props;
    this.arranged = this.sizesNow();
    const [start, end] = rangeOf(items, this.state);
    const above = area.scrollTop;
    const below = area.scrollHeight - above - area.clientHeight;
    const atEnd = end === items.length && below <= nearEnd;
    this.anchor = atEnd ? null : this.find();
    const { first, last, leftAt } = this.state;
    onPlace(this.anchor && { first, last, leftAt, ...this.anchor });
    if (atEnd !== (this.state.leftAt === null))
      this.setState(
        atEnd
          ? // Selected text stays in the document.
            (state) => ({
              leftAt: null,
              first: selecting(area) ? state.first : null,
            })
          : {
              leftAt: items.at(-1)?.key ?? null,
              first: items[start]?.key ?? null,
            },
      );
    else if (atEnd && end - start > most && !selecting(area))
      this.setState({ first: null });
    if (above < area.clientHeight) {
      if (start > 0)
        this.setState((state) => extendUp(items, state, selecting(area)));
      else if (hasOlder) onOlder();
    }
    if (below < area.clientHeight && end < items.length)
      this.setState((state) => extendDown(items, state, selecting(area)));
  };

  readonly toEnd = (): void => {
    this.setState({ first: null, last: null, leftAt: null });
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'End') return;
    event.preventDefault();
    this.toEnd();
  };

  override render(): ReactNode {
    const { items, row, top } = this.props;
    const { leftAt } = this.state;
    const [start, end] = rangeOf(items, this.state);
    return (
      <div className="history" inert={this.props.behind}>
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
            {items.slice(start, end).map(row)}
          </ol>
        </div>
        {leftAt !== null && (
          <button type="button" className="to-end" onClick={this.toEnd}>
            <Icon name="down" />
            {items.at(-1)?.key === leftAt ? 'Mais recentes' : 'Novas mensagens'}
          </button>
        )}
      </div>
    );
  }
}

/** Whether the person has text selected here. Removing its rows would lose it. */
function selecting(area: HTMLElement): boolean {
  const selection = document.getSelection();
  return (
    selection !== null &&
    !selection.isCollapsed &&
    selection.containsNode(area, true)
  );
}

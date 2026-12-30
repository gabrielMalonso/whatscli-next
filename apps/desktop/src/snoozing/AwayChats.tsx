import { Component, createRef } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { leave } from '../motion.ts';
import './snoozing.css';

type Props = {
  open: boolean;
  /** The list passes below them. */
  covers: boolean;
  /** How high the list is, which leaves them the rest, or null when it only says it is empty. */
  above: number | null;
  children: ReactNode;
};
/** How much of a row was seen, and how far it was from its place. */
type Seen = { opacity: string; from: string };
type Was = {
  tops: [HTMLElement, number][];
  rows: Map<string, Seen>;
  /** The open chat shows also while they are closed: how far below the top of them it was. */
  kept: Map<string, number>;
};

/** The rows after these come with the last of them, so many chats take no longer. */
const most = 6;

const topOf = (element: Element): number => element.getBoundingClientRect().top;
const rowsIn = (element: Element | null): HTMLElement[] => [
  ...(element?.querySelectorAll<HTMLElement>('.row') ?? []),
];

function seenIn(rows: readonly HTMLElement[]): Map<string, Seen> {
  return new Map(
    rows.map((row) => {
      const { opacity, transform } = getComputedStyle(row);
      const from = `${new DOMMatrix(transform).m42}px`;
      return [row.dataset.key!, { opacity, from }];
    }),
  );
}

/** Moves as the style sheet says, once: shown again later, it would start again. */
function move(element: HTMLElement): void {
  element.dataset.moves = '';
  const end = () => delete element.dataset.moves;
  void Promise.all(
    element.getAnimations().map(({ finished }) => finished),
  ).then(
    end,
    // Stopped by a click it started again, and with the list out of sight it did not.
    () => element.getAnimations().length || end(),
  );
}

/**
 * The chats that are away, at the end of the list. A click opens and closes them at once, and then
 * they are drawn from where everything was, also halfway. Nothing else that changes in them moves.
 */
export class AwayChats extends Component<Props> {
  private readonly box = createRef<HTMLDivElement>();
  /** How far down its heading went, for the picture of the rows. */
  private down = 0;

  override getSnapshotBeforeUpdate({ open }: Props): Was | null {
    if (open === this.props.open) return null;
    const box = this.box.current!;
    const list = box.closest('.list')!;
    const all = list.querySelector<HTMLElement>('.all')!;
    const block = box.querySelector<HTMLElement>('.block');
    const picture = list.querySelector('.away-rows');
    const shown = rowsIn(block);
    const rows = seenIn([...rowsIn(picture), ...shown]);
    picture?.remove();
    const top = topOf(box);
    const kept = new Map(
      open ? [] : shown.map((row) => [row.dataset.key!, topOf(row) - top]),
    );
    if (block && open) this.sink(block, rows, list);
    return {
      tops: [
        [box, top],
        // At its very end, the list has less to scroll once they close.
        [all, topOf(all)],
      ],
      rows,
      kept,
    };
  }

  override componentDidUpdate(_: Props, _1: unknown, was: Was | null): void {
    if (!was) return;
    for (const [element] of was.tops) delete element.dataset.moves;
    for (const [element, top] of was.tops) {
      const by = top - topOf(element);
      if (element === this.box.current) this.down = -by;
      if (Math.abs(by) < 1) continue;
      element.style.setProperty('--from', `${by}px`);
      move(element);
    }
    const box = this.box.current!;
    if (!this.props.open) {
      // The rows go below the one that stays, which was there all the time.
      this.down += box.querySelector<HTMLElement>('.block')?.offsetHeight ?? 0;
      return;
    }
    const { clientHeight } = box;
    const top = topOf(box);
    const tops = rowsIn(box).map((row) => topOf(row) - top);
    for (const [index, row] of rowsIn(box).entries()) {
      if (row.offsetTop > clientHeight) break;
      const seen = was.rows.get(row.dataset.key!);
      row.style.setProperty('--at', `${Math.min(index + 1, most)}`);
      if (seen) {
        row.style.setProperty('--faint', seen.opacity);
        row.style.setProperty('--from', seen.from);
      }
      const from = was.kept.get(row.dataset.key!);
      if (from !== undefined) {
        // From its place alone to the one among the others, with their heading.
        row.style.setProperty('--at', '0');
        row.style.setProperty('--from', `${from - tops[index]!}px`);
      }
      move(row);
    }
  }

  /** A picture of the rows goes down with their heading. */
  private sink(
    block: HTMLElement,
    rows: ReadonlyMap<string, Seen>,
    list: Element,
  ): void {
    const heading = block.previousElementSibling!.getBoundingClientRect();
    // What was scrolled under the heading does not show over the list.
    const hidden = Math.max(0, heading.bottom - topOf(block));
    leave(
      block,
      'away-rows',
      (picture) => {
        picture.style.clipPath = `inset(${hidden}px 0 0)`;
        picture.style.setProperty('--by', `${this.down}px`);
        for (const row of rowsIn(picture)) {
          const { opacity, from } = rows.get(row.dataset.key!)!;
          row.removeAttribute('id');
          Object.assign(row.style, {
            opacity,
            transform: `translateY(${from})`,
          });
        }
        return true;
      },
      list,
    );
  }

  override render(): ReactNode {
    const { covers, above, children } = this.props;
    return (
      <div
        ref={this.box}
        className={covers ? 'away covers' : 'away'}
        role="presentation"
        style={
          { '--above': above === null ? null : `${above}px` } as CSSProperties
        }
      >
        {children}
      </div>
    );
  }
}

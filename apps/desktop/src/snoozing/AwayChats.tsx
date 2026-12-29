import { Component, createRef } from 'react';
import type { ReactNode } from 'react';
import { leave } from '../motion.ts';
import './snoozing.css';

type Props = { open: boolean; children: ReactNode };
/** How much of a row was seen, and how far it was from its place. */
type Seen = { opacity: string; from: string };
type Was = { tops: [HTMLElement, number][]; rows: Map<string, Seen> };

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
    const rows = seenIn(rowsIn(block ?? picture));
    picture?.remove();
    const top = topOf(box);
    if (block) this.sink(block, rows, list);
    return {
      tops: [
        [box, top],
        // At its very end, the list has less to scroll once they close.
        [all, topOf(all)],
      ],
      rows,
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
    const { clientHeight } = this.box.current!;
    for (const [index, row] of rowsIn(this.box.current).entries()) {
      if (row.offsetTop > clientHeight) break;
      const seen = was.rows.get(row.dataset.key!);
      row.style.setProperty('--at', `${Math.min(index + 1, most)}`);
      if (seen) {
        row.style.setProperty('--faint', seen.opacity);
        row.style.setProperty('--from', seen.from);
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
    return (
      <div ref={this.box} className="away" role="presentation">
        {this.props.children}
      </div>
    );
  }
}

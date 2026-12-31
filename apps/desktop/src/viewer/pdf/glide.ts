import { isCalm, timeOf } from '../pace.ts';
import type { Layout } from './layout.ts';

/** A page on screen, also halfway to its place: its middle, and how wide it is. */
type Spot = { x: number; y: number; width: number };

const sheetsIn = (area: HTMLElement): HTMLElement[] => [
  ...area.querySelectorAll<HTMLElement>('[data-page]'),
];

const middleOf = ({ left, top, width, height }: DOMRect) => ({
  x: left + width / 2,
  y: top + height / 2,
});

/**
 * Takes the pages from where they are on screen to another size or place. They are there from
 * the first moment, and only what is drawn of them moves, stretched: nothing is drawn again for it,
 * and the scroll, the words and the marks know nothing of it.
 */
export class Glide {
  private spotOf: ((page: number) => Spot) | null = null;
  private moved = new WeakSet<HTMLElement>();
  /** They have their new places. */
  private isGoing = false;

  /** Just before the change. When nothing changes in the next two frames, nothing glides. */
  hold(area: HTMLElement, layout: Layout): void {
    if (isCalm()) return;
    const seen = new Map(
      sheetsIn(area).map((sheet) => {
        const box = sheet.getBoundingClientRect();
        const spot = { ...middleOf(box), width: box.width };
        return [Number(sheet.dataset.page), spot];
      }),
    );
    const from = area.firstElementChild!.getBoundingClientRect();
    const spotOf = (page: number): Spot => {
      const { left, top, width, height } = layout.boxOf(page);
      return (
        seen.get(page) ?? {
          x: from.left + left + width / 2,
          y: from.top + top + height / 2,
          width,
        }
      );
    };
    this.spotOf = spotOf;
    this.moved = new WeakSet();
    this.isGoing = false;
    const forget = () => {
      if (this.spotOf === spotOf) this.spotOf = null;
    };
    requestAnimationFrame(() => requestAnimationFrame(forget));
  }

  /** The pages have their new places. Whether something moves. */
  go(area: HTMLElement): boolean {
    this.isGoing = this.spotOf !== null;
    this.join(area);
    return this.isGoing;
  }

  /** Also those that come with the change, as more of them fit. */
  join(area: HTMLElement): void {
    const { spotOf } = this;
    if (!spotOf || !this.isGoing) return;
    const options = {
      duration: timeOf(area, '--time-photo-back'),
      easing: getComputedStyle(area).getPropertyValue('--ease-back').trim(),
    };
    for (const sheet of sheetsIn(area)) {
      if (this.moved.has(sheet)) continue;
      this.moved.add(sheet);
      for (const before of sheet.getAnimations()) before.cancel();
      const now = sheet.getBoundingClientRect();
      const { x, y } = middleOf(now);
      const was = spotOf(Number(sheet.dataset.page));
      const transform = `translate(${was.x - x}px, ${was.y - y}px) scale(${was.width / now.width})`;
      sheet.animate([{ transform }, { transform: 'none' }], options);
    }
  }
}

/** The pages took another turn. All of them turning would be a lot to see: they are there, and show. */
export function showTurned(area: HTMLElement): void {
  area.animate([{ opacity: 0.2 }, {}], timeOf(area, '--time-turn'));
}

/** When what an element is in, or what is in it, is still. */
export const still = (element: Element, within = false): Promise<unknown> =>
  Promise.allSettled(
    element.getAnimations({ subtree: within }).map(({ finished }) => finished),
  );

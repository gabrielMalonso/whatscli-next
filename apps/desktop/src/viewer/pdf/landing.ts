import { blankOf, growthOf } from '../grow.ts';

/** What can only wait, what may be drawn but not shown yet, and what is in its place. */
export type Stage = 'grows' | 'nears' | 'landed';

/** From this part of its time on, the paper is almost in its place, whatever the pace. */
const nearly = 0.5;

/** Whether the first page is where the blank paper is, and as large: one of A4, standing. */
function isSame(pages: HTMLElement, blank: HTMLElement): boolean {
  const page = pages.querySelector('.paper-sheet')!.getBoundingClientRect();
  const paper = blank.getBoundingClientRect();
  return (['left', 'top', 'width', 'height'] as const).every(
    (side) => Math.abs(page[side] - paper[side]) < 2,
  );
}

/**
 * To draw a page takes a while. So the blank paper alone makes the whole movement, with nothing
 * drawn in the part of it that is seen most, and the pages are there as it ends. At once, when the
 * paper does not move.
 */
export function whenLanded(
  pages: HTMLElement,
  onStage: (stage: Stage) => void,
): void {
  const blank = blankOf(pages);
  const move = growthOf(blank);
  if (!blank || !move) {
    blank?.classList.add('gone');
    onStage('landed');
    return;
  }
  // Not seen yet, but the keys and the scroll are already theirs.
  Object.assign(pages.style, { opacity: '0', animation: 'none' });
  const end = Number(move.effect!.getComputedTiming().endTime);
  let landed = false;
  const look = () => {
    // The page can be busy for all of the movement, and then this comes after its end.
    if (landed || move.currentTime === null) return;
    if (Number(move.currentTime) < nearly * end) requestAnimationFrame(look);
    else onStage('nears');
  };
  look();
  const land = () => {
    landed = true;
    pages.style.opacity = '';
    // One of another shape comes softly. The paper goes once they are over it, or both would be faint.
    if (!isSame(pages, blank))
      pages.style.animation = 'motion-show var(--time-gone) ease-out';
    blank.style.transitionDelay = 'var(--time-gone)';
    blank.classList.add('gone');
    onStage('landed');
  };
  // Also when something else ended it.
  move.finished.then(land, () => blank.isConnected && land());
}

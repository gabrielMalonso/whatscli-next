import { largeIn, photoIn } from './picture.ts';
import { placeOver, within } from './place.ts';
import type { Box } from './place.ts';

/** Who hides each photo of the conversation now: the last one that asked says when it shows. */
const hiders = new WeakMap<HTMLElement, object>();

/** Hides a photo of the conversation while the same one moves over it, until `moves` end. */
function hideWhile(photo: HTMLElement, moves: readonly Animation[]): void {
  // A card stays: what opens from it does not look the same.
  const image = photo.matches('.paper')
    ? null
    : photo.querySelector<HTMLElement>('img');
  if (!image) return;
  const hider = {};
  hiders.set(image, hider);
  image.style.visibility = 'hidden';
  void ended(moves).then(() => {
    if (hiders.get(image) === hider) image.style.visibility = '';
  });
}

const ended = (moves: readonly Animation[]) =>
  Promise.allSettled(moves.map(({ finished }) => finished));

/**
 * What a message, or a file that waits to be sent, shows of itself: its photo, or the paper of its
 * card. Null when it is not on screen.
 */
function smallIn(found: HTMLElement | null | undefined): HTMLElement | null {
  const small = found?.querySelector<HTMLElement>('.paper') ?? found;
  if (!small?.checkVisibility({ visibilityProperty: true })) return null;
  const { width, height } = within(
    small.getBoundingClientRect(),
    small.closest('.area, .body, .files')!.getBoundingClientRect(),
  );
  return width > 0 && height > 0 ? small : null;
}

/** That of a message, in the panel or in the conversation. */
export const smallOf = (key: string, inPanel: boolean): HTMLElement | null => {
  const id = CSS.escape(key);
  return smallIn(
    document.querySelector<HTMLElement>(
      inPanel
        ? `.panel [data-photo="${id}"]`
        : `.area [data-key="${id}"] :is(.photo, .paper)`,
    ),
  );
};

/** That of the file of the text box that is `at` among those that open. */
export const smallAt = (at: number): HTMLElement | null =>
  smallIn(document.querySelectorAll<HTMLElement>('.files .look')[at]);

/** What of `large` shows in the window: all of it, or most of the page or the sheet that it scrolls. */
function seenOf(large: HTMLElement): Box {
  const all = large.getBoundingClientRect();
  // The paper of a page can be longer than the window.
  if (large.matches('.blank'))
    return within(all, large.parentElement!.getBoundingClientRect());
  const parts = [...large.querySelectorAll('.paper-sheet, pre')].map((sheet) =>
    within(sheet.getBoundingClientRect(), all),
  );
  const size = ({ width, height }: Box) =>
    Math.max(0, width) * Math.max(0, height);
  parts.sort((one, other) => size(other) - size(one));
  return parts[0] && size(parts[0]) ? parts[0] : all;
}

/** Where the small one is, for the large one. */
function placeOf(small: HTMLElement, large: HTMLElement) {
  return placeOver(
    small.getBoundingClientRect(),
    parseFloat(getComputedStyle(small).borderTopLeftRadius) || 0,
    seenOf(large),
    large.getBoundingClientRect(),
  );
}

/** What the blank paper of the open file grows from. */
let origin: HTMLElement | null = null;

function grow(large: HTMLElement, small: HTMLElement): void {
  large.classList.remove('grows');
  const { transformOrigin, transform, clipPath } = placeOf(small, large);
  large.style.transformOrigin = transformOrigin;
  large.style.setProperty('--there', transform);
  large.style.setProperty('--there-cut', clipPath);
  large.classList.add('grows');
  hideWhile(small, large.getAnimations());
}

/**
 * The photo of an open viewer grows from the small one of its message. While the file is still to
 * come, its preview does, or the blank paper of what is read. Without a small one on screen, it only
 * shows. The movement itself is in `grow.css`.
 */
export function growFrom(viewer: HTMLElement, small: HTMLElement | null): void {
  // One that was going back would be behind.
  for (const picture of document.querySelectorAll('.photo-leaves'))
    picture.remove();
  const photo = photoIn(viewer);
  const large = photo ?? viewer.querySelector<HTMLElement>('.frame, .blank');
  origin = small;
  if (!large || !small) return;
  if (!photo || photo.complete) grow(large, small);
  else photo.addEventListener('load', () => grow(photo, small), { once: true });
}

const blankOf = (sheet: HTMLElement) =>
  sheet.closest('dialog')!.querySelector<HTMLElement>('.blank:not(.gone)');

/** The blank paper on its way from the small one, if it is. */
const growthOf = (blank: HTMLElement | null) =>
  blank?.classList.contains('grows') ? blank.getAnimations()[0] : undefined;

/** What can only wait, what may be drawn but not shown yet, and what is in its place. */
export type Stage = 'grows' | 'nears' | 'landed';

/** From this part of its time on, the paper is almost in its place, whatever the pace. */
const nearly = 0.5;

/**
 * For what takes the page a while to draw. The blank paper alone makes the whole movement, with
 * nothing drawn in the part of it that is seen most, and what is read is there as it ends. At
 * once, when the paper does not move.
 */
export function whenLanded(
  sheet: HTMLElement,
  onStage: (stage: Stage) => void,
): void {
  const blank = blankOf(sheet);
  const move = growthOf(blank);
  if (!blank || !move) {
    blank?.classList.add('gone');
    onStage('landed');
    return;
  }
  const end = Number(move.effect!.getComputedTiming().endTime);
  const look = () => {
    if (move.playState !== 'running' && move.playState !== 'paused') return;
    if (Number(move.currentTime) < nearly * end) requestAnimationFrame(look);
    else onStage('nears');
  };
  look();
  move.finished.then(
    () => {
      blank.classList.add('gone', 'landed');
      onStage('landed');
    },
    // It closed.
    () => {},
  );
}

/**
 * What is read is here, in place of its blank paper. It goes on with the movement of that one, and
 * once that ended it only shows.
 */
export function takePlace(sheet: HTMLElement): void {
  const blank = blankOf(sheet);
  if (!blank) return;
  const move = growthOf(blank);
  // None yet, when nothing of it was drawn. Read before the paper goes: its movement ends with it,
  // and would begin again.
  const currentTime = move?.currentTime ?? 0;
  blank.classList.add('gone');
  if (!move || !origin?.isConnected) return;
  blank.style.transition = 'none';
  grow(sheet, origin);
  for (const one of sheet.getAnimations()) one.currentTime = currentTime;
}

/**
 * Call it just before the viewer closes. It closes at once, and the conversation is there to be
 * used: what goes back to the small one is a picture of the large one, which takes no click.
 */
export function goBack(viewer: HTMLElement, small: HTMLElement | null): void {
  const picture = document.createElement('div');
  picture.className = 'photo-leaves';
  picture.ariaHidden = 'true';
  picture.inert = true;
  const shade = document.createElement('div');
  const { opacity, backgroundColor } = getComputedStyle(viewer, '::backdrop');
  Object.assign(shade.style, { opacity, backgroundColor });
  picture.append(shade);
  origin = null;

  const open = largeIn(viewer);
  let copy: HTMLElement | null = null;
  if (open) {
    const { large } = open;
    // It can still be growing, or be enlarged: it goes on from there.
    const { transform, transformOrigin, clipPath, borderRadius, opacity } =
      getComputedStyle(large);
    large.classList.remove('grows');
    large.style.transform = '';
    const at = large.getBoundingClientRect();
    const place = small && placeOf(small, large);
    copy = open.copy();
    copy.classList.remove('gone');
    copy.classList.add('flies');
    if (place) {
      copy.style.setProperty('--there', place.transform);
      copy.style.setProperty('--there-cut', place.clipPath);
      copy.classList.add('lands');
      // The card shows under it, before it is there.
      copy.classList.toggle('melts', small!.matches('.paper'));
    }
    Object.assign(copy.style, {
      left: `${at.left}px`,
      top: `${at.top}px`,
      width: `${at.width}px`,
      height: `${at.height}px`,
      opacity,
      transform,
      transformOrigin:
        transform === 'none' && place ? place.transformOrigin : transformOrigin,
      clipPath:
        clipPath === 'none' ? `inset(0 round ${borderRadius})` : clipPath,
    });
    picture.append(copy);
  }
  document.body.append(picture);
  // A wide table, which knows it only now.
  if (open?.large.matches('.cells')) copy!.scrollLeft = open.large.scrollLeft;
  const moves = picture.getAnimations({ subtree: true });
  if (small) hideWhile(small, moves);
  void ended(moves).then(() => {
    picture.remove();
    // WebKit would keep their pixels until it next looks for what nobody uses.
    for (const canvas of picture.querySelectorAll('canvas'))
      canvas.width = canvas.height = 0;
  });
}

import { boxOf } from '../media/look.ts';

/** Who hides each photo of the conversation now: the last one that asked says when it shows. */
const hiders = new WeakMap<HTMLElement, object>();

/** Hides a photo of the conversation while the same one moves over it, until `moves` end. */
function hideWhile(photo: HTMLElement, moves: readonly Animation[]): void {
  const image = photo.querySelector<HTMLElement>('img');
  if (!image) return;
  const hider = {};
  hiders.set(image, hider);
  image.style.visibility = 'hidden';
  void Promise.allSettled(moves.map(({ finished }) => finished)).then(() => {
    if (hiders.get(image) === hider) image.style.visibility = '';
  });
}

/** The small photo of a message, when it is on screen: the panel's, or the conversation's. */
function smallOf(key: string, inPanel: boolean): HTMLElement | null {
  const small = document.querySelector<HTMLElement>(
    `${inPanel ? '.panel' : '.area'} [data-photo="${CSS.escape(key)}"]`,
  );
  if (!small?.checkVisibility({ visibilityProperty: true })) return null;
  const { top, bottom } = small.getBoundingClientRect();
  const around = small.closest('.area, .body')!.getBoundingClientRect();
  return bottom > around.top && top < around.bottom ? small : null;
}

/** Where the small photo is, for the style of the large one. */
function placeOf(small: HTMLElement, large: DOMRect) {
  return boxOf(
    small.getBoundingClientRect(),
    parseFloat(getComputedStyle(small).borderTopLeftRadius) || 0,
    large,
  );
}

const photoIn = (viewer: HTMLElement): HTMLImageElement | null =>
  viewer.querySelector('figure > img');

/**
 * The photo of an open viewer grows from the small one of its message, or its preview does while the
 * file is still to come. Without a small one on screen, it only shows. The movement itself is in
 * `grow.css`.
 */
export function growFrom(
  viewer: HTMLElement,
  key: string,
  inPanel: boolean,
): void {
  // One that was going back would be behind.
  for (const picture of document.querySelectorAll('.photo-leaves'))
    picture.remove();
  const photo = photoIn(viewer);
  const large = photo ?? viewer.querySelector<HTMLElement>('.frame');
  const small = smallOf(key, inPanel);
  if (!large || !small) return;
  const grow = () => {
    large.classList.remove('grows');
    const { transform, clipPath } = placeOf(
      small,
      large.getBoundingClientRect(),
    );
    large.style.setProperty('--there', transform);
    large.style.setProperty('--there-cut', clipPath);
    large.classList.add('grows');
    hideWhile(small, large.getAnimations());
  };
  if (!photo || photo.complete) grow();
  else photo.addEventListener('load', grow, { once: true });
}

/**
 * Call it just before the viewer closes. It closes at once, and the conversation is there to be
 * used: what goes back to the small photo is a picture of the large one, which takes no click.
 */
export function goBack(
  viewer: HTMLElement,
  key: string | undefined,
  inPanel: boolean,
): void {
  const picture = document.createElement('div');
  picture.className = 'photo-leaves';
  picture.ariaHidden = 'true';
  picture.inert = true;
  const shade = document.createElement('div');
  const { opacity, backgroundColor } = getComputedStyle(viewer, '::backdrop');
  Object.assign(shade.style, { opacity, backgroundColor });
  picture.append(shade);

  const large = photoIn(viewer);
  let small: HTMLElement | null = null;
  if (large?.complete) {
    if (key !== undefined) small = smallOf(key, inPanel);
    // It can still be growing, or be enlarged: it goes on from there.
    const { transform, clipPath, borderRadius } = getComputedStyle(large);
    large.classList.remove('grows');
    large.style.transform = '';
    const at = large.getBoundingClientRect();
    const image = large.cloneNode() as HTMLImageElement;
    Object.assign(image.style, {
      left: `${at.left}px`,
      top: `${at.top}px`,
      width: `${at.width}px`,
      height: `${at.height}px`,
      transform,
      clipPath:
        clipPath === 'none' ? `inset(0 round ${borderRadius})` : clipPath,
    });
    if (small) {
      const there = placeOf(small, at);
      image.style.setProperty('--there', there.transform);
      image.style.setProperty('--there-cut', there.clipPath);
      image.className = 'lands';
    }
    picture.append(image);
  }
  document.body.append(picture);
  const moves = picture.getAnimations({ subtree: true });
  if (small) hideWhile(small, moves);
  void Promise.allSettled(moves.map(({ finished }) => finished)).then(() =>
    picture.remove(),
  );
}

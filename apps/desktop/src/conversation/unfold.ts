/** What moves while a row changes of height, until `end`. */
export type Unfolding = { end: () => void };

const timeOf = (style: CSSStyleDeclaration, name: string): number => {
  const said = style.getPropertyValue(name);
  // The build can write it in seconds.
  return parseFloat(said) * (said.endsWith('ms') ? 1 : 1000);
};

/**
 * A row has its new height, and everything is where it stays. Its bubble goes there from the
 * height that was seen, `tall`, with the rows below on its edge, and all of them from `by` px
 * away. The row keeps its room meanwhile, so nothing else is laid out again and the scroll has
 * nothing to follow. Null when there is nothing to move, as for who asked for less motion.
 */
export function unfold(
  row: HTMLElement,
  bubble: HTMLElement,
  { tall, by }: { tall: number; by: number },
  area: DOMRect,
  done: () => void,
): Unfolding | null {
  const { height } = bubble.getBoundingClientRect();
  const style = getComputedStyle(row);
  const opens = height > tall;
  const duration = timeOf(style, opens ? '--time-words' : '--time-words-back');
  if (!duration || Math.abs(height - tall) < 1) return null;
  const wanted = style.getPropertyValue(opens ? '--ease-words' : '--ease-back');
  // WebKit before 17.2 knows no `linear()`, and refuses the whole movement.
  const easing = CSS.supports('transition-timing-function', wanted)
    ? wanted
    : 'ease-out';
  const moves: Animation[] = [];
  const move = (element: Element, frames: Keyframe[]) =>
    moves.push(element.animate(frames, { duration, easing }));
  // Not a `transform`: WebKit can draw that one apart from the page, by another clock, and it then
  // goes ahead of the height whenever the page is late.
  const slide = (element: Element, far: number) => {
    if (Math.abs(far) >= 1)
      move(element, [{ top: `${far}px` }, { top: '0px' }]);
  };
  // Measured before anything moves.
  const below: Element[] = [];
  const far = Math.abs(height - tall) + Math.abs(by);
  for (let next = row.nextElementSibling; next; next = next.nextElementSibling)
    if (next.getBoundingClientRect().top < area.bottom + far) below.push(next);
    else break;
  row.style.height = `${row.getBoundingClientRect().height}px`;
  if (opens) row.dataset.unfolds = '';
  move(bubble, [{ height: `${tall}px` }, { height: `${height}px` }]);
  for (const one of below) slide(one, tall - height);
  slide(row.parentElement!, by);
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    for (const one of moves) one.cancel();
    row.style.height = '';
    delete row.dataset.unfolds;
  };
  moves[0]!.onfinish = () => {
    if (ended) return;
    end();
    done();
  };
  return { end };
}

/**
 * Words that close leave the document at once, and a picture of them fades in their place, in the
 * bubble. Call it from the cleanup of a layout effect.
 */
export function fade(words: HTMLElement): void {
  const bubble = words.closest('.bubble');
  if (!bubble) return;
  const { offsetTop, offsetLeft, offsetWidth, offsetHeight } = words;
  const copy = words.cloneNode(true) as HTMLElement;
  queueMicrotask(() => {
    if (words.isConnected || !bubble.isConnected) return;
    const duration = timeOf(getComputedStyle(bubble), '--time-words-back') / 2;
    if (!duration) return;
    // As large as the bubble, which gets lower: words outside it would be more to scroll.
    const picture = document.createElement('div');
    picture.className = 'words-leave';
    picture.inert = true;
    picture.ariaHidden = 'true';
    Object.assign(copy.style, {
      position: 'absolute',
      top: `${offsetTop}px`,
      left: `${offsetLeft}px`,
      width: `${offsetWidth}px`,
      height: `${offsetHeight}px`,
    });
    picture.append(copy);
    bubble.append(picture);
    const leaves = picture.animate([{}, { opacity: 0 }], duration);
    leaves.onfinish = leaves.oncancel = () => picture.remove();
  });
}

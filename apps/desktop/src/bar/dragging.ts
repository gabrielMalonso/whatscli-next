import { between, makesRoom, moved, placeAt, pull, within } from './places.ts';
import type { Slot } from './places.ts';

/** How far the mouse goes, in px, before a click is a drag. */
const slack = 4;
/** How fast the bar scrolls at its very end, in px for each ms. */
const fastest = 0.6;

const allIn = (bar: HTMLElement): HTMLElement[] => [
  ...bar.querySelectorAll<HTMLElement>('[data-account]'),
];
const still = (): boolean =>
  matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Notes where each account is drawn, also halfway to its place. The returned function, once the
 * document is as it stays, slides each one from there. `held` goes over the others.
 */
export function slide(bar: HTMLElement, held: HTMLElement): () => void {
  const tile = held.querySelector('.tile')!;
  const { transform } = getComputedStyle(tile);
  const was = new Map(
    allIn(bar).map((one) => [one, one.getBoundingClientRect().top]),
  );
  return () => {
    if (still()) return;
    const style = getComputedStyle(bar);
    const said = style.getPropertyValue('--time-row');
    const options = {
      // The build can write it in seconds.
      duration: parseFloat(said) * (said.endsWith('ms') ? 1 : 1000),
      easing: style.getPropertyValue('--row-ease'),
    };
    for (const one of allIn(bar)) {
      for (const before of one.getAnimations()) before.cancel();
      const old = was.get(one);
      const by = old === undefined ? 0 : old - one.getBoundingClientRect().top;
      if (Math.abs(by) < 1) continue;
      const frames = [{ transform: `translateY(${by}px)` }, {}];
      const zIndex = one === held ? 2 : 1;
      one.animate(
        frames.map((frame) => ({ ...frame, zIndex })),
        options,
      );
    }
    tile.animate([{ transform }, {}], options);
  };
}

/**
 * From a press on an account: a click stays one, and past a few pixels the account follows the
 * mouse along the bar, and the others make it room. `drop` hears the new order, and changes the
 * document at once. Esc, or letting go away from the bar, puts it back. The returned function does
 * too.
 */
export function drag(
  press: PointerEvent,
  held: HTMLElement,
  drop: (accounts: string[]) => void,
): () => void {
  const bar = held.parentElement!;
  const all = allIn(bar);
  const from = all.indexOf(held);
  const ends = new AbortController();
  const { signal } = ends;
  let last = press;
  /** Each place from the top of what scrolls, and how far it was scrolled. */
  let lifted: { slots: Slot[]; scroll: number } | null = null;
  let to = from;
  let frame = 0;
  let before = 0;

  const lift = (): void => {
    // Without what is still on its way to its place.
    for (const one of all)
      for (const motion of one.getAnimations()) motion.cancel();
    const scroll = bar.scrollTop;
    const base = scroll - bar.getBoundingClientRect().top;
    const slots = all.map((one) => {
      const { top, height } = one.getBoundingClientRect();
      return { top: top + base, height };
    });
    lifted = { slots, scroll };
    bar.dataset.arranging = '';
    held.dataset.held = '';
    // Also outside the window.
    held.setPointerCapture(press.pointerId);
    // The end of a drag is not a click, nor is the end of a press that Esc gave up.
    const pressed = new AbortController();
    addEventListener('pointerdown', () => pressed.abort(), {
      capture: true,
      signal: pressed.signal,
    });
    addEventListener(
      'click',
      (event) => {
        // A key that clicks has no count.
        if (!event.detail) return;
        event.preventDefault();
        event.stopPropagation();
      },
      { capture: true, signal: pressed.signal },
    );
    before = performance.now();
    frame = requestAnimationFrame(draw);
  };

  const follow = ({ slots, scroll }: NonNullable<typeof lifted>): void => {
    const by = last.clientY - press.clientY + bar.scrollTop - scroll;
    held.style.transform = `translateY(${within(slots, from, by)}px)`;
    // It can leave the bar by as much as the bar is wide: a hand does not go straight.
    const { left, right, top, bottom, width } = bar.getBoundingClientRect();
    const { clientX: x, clientY: y } = last;
    const away =
      x < left - width ||
      x > right + width ||
      y < top - width ||
      y > bottom + width;
    const over = away ? from : placeAt(slots, from, by);
    if (over === to) return;
    to = over;
    all.forEach((one, index) => {
      if (one === held) return;
      const far = between(slots, index, makesRoom(index, from, to));
      one.style.transform = far ? `translateY(${far}px)` : '';
    });
  };

  const draw = (now: number): void => {
    if (!lifted) return;
    const { top } = bar.getBoundingClientRect();
    // The gear stands over the end of what scrolls.
    const end = bar.querySelector('.gear')!.getBoundingClientRect().top;
    // As the places are measured.
    const base = bar.scrollTop - top;
    const speed = pull(
      { top: top + base, bottom: end + base, pointer: last.clientY + base },
      lifted.slots,
      held.offsetHeight,
    );
    // Not as it is only lifted there, on its way to the other end.
    if (speed * (last.clientY - press.clientY) > 0)
      bar.scrollTop += speed * fastest * (now - before);
    before = now;
    follow(lifted);
    frame = requestAnimationFrame(draw);
  };

  const end = (dropped: boolean): void => {
    if (signal.aborted) return;
    ends.abort();
    cancelAnimationFrame(frame);
    if (!lifted) return;
    if (dropped) follow(lifted);
    const settle = slide(bar, held);
    if (held.hasPointerCapture(press.pointerId))
      held.releasePointerCapture(press.pointerId);
    delete bar.dataset.arranging;
    delete held.dataset.held;
    for (const one of all) one.style.transform = '';
    if (dropped && to !== from)
      drop(
        moved(
          all.map((one) => one.dataset.account!),
          from,
          to,
        ),
      );
    settle();
  };
  const giveUp = (): void => end(false);

  addEventListener(
    'pointermove',
    (event) => {
      if (event.pointerId !== press.pointerId) return;
      // It was let go where the page could not hear it.
      if (!(event.buttons & 1)) return giveUp();
      last = event;
      const { clientX, clientY } = event;
      const far = Math.hypot(clientX - press.clientX, clientY - press.clientY);
      if (!lifted && far > slack) lift();
    },
    { signal },
  );
  addEventListener(
    'pointerup',
    (event) => {
      last = event;
      end(true);
    },
    { signal },
  );
  addEventListener('pointercancel', giveUp, { signal });
  addEventListener('blur', giveUp, { signal });
  addEventListener(
    'keydown',
    (event) => {
      if (event.key !== 'Escape' || !lifted) return;
      // Not also for what is open.
      event.preventDefault();
      event.stopImmediatePropagation();
      giveUp();
    },
    { capture: true, signal },
  );
  // No text is selected on the way, and the system draws no copy of a picture.
  for (const name of ['selectstart', 'dragstart'])
    addEventListener(name, (event) => event.preventDefault(), { signal });
  return giveUp;
}

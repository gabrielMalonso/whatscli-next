import { today } from './message.ts';

/** How long it stays after the last movement. */
const linger = 1600;
/** Used now: it stays, and says "Hoje" too. */
const held = ':hover, :focus-visible, [aria-expanded=true]';

/** The place of the first element that `is`, among those that begin with others that are not. */
export function firstOf(
  elements: ArrayLike<Element>,
  is: (element: Element) => boolean,
): number {
  let from = 0;
  let to = elements.length;
  while (from < to) {
    const middle = (from + to) >> 1;
    if (is(elements[middle]!)) to = middle;
    else from = middle + 1;
  }
  return from;
}

/**
 * The day of what is at the top of the conversation, over it, while the person scrolls. The one in
 * the middle that gets there hides under it, so no day is there twice, and the next one pushes it
 * out. It is drawn by hand: a scroll draws no row again.
 */
export class DayOnTop {
  /** Not zero while it is wanted. */
  private timer = 0;
  private under: Element | undefined;
  /** The one in the middle that it says, or undefined when that is before the first row. */
  day: Element | undefined;

  /** The person scrolled. Call `place` after it. */
  wake(label: HTMLElement): void {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      if (label.matches(held)) this.wake(label);
      else this.sleep(label);
    }, linger);
  }

  sleep(label: HTMLElement): void {
    clearTimeout(this.timer);
    this.timer = 0;
    label.classList.remove('shown');
    this.hide(undefined);
  }

  /** Reads all, and then writes. `before` is the day that the first row goes on with. */
  place(
    area: HTMLElement,
    label: HTMLElement,
    before: () => string | null | undefined,
  ): void {
    if (!this.timer) return;
    const days = area.getElementsByClassName('day');
    const { top } = area.getBoundingClientRect();
    const { offsetTop: gap, offsetHeight: height } = label;
    const topOf = (day: Element) => day.getBoundingClientRect().top - top;
    const next = firstOf(days, (day) => topOf(day) > gap);
    const day = (this.day = days[next - 1]);
    const text = day ? day.textContent : before();
    const shown = !!text && (text !== today || label.matches(held));
    const inSight = !!day && topOf(day) > -height;
    const push = next < days.length ? topOf(days[next]!) - 2 * gap - height : 0;

    this.hide(shown ? day : undefined);
    // It takes the place of the one in sight at once, or both would be half there.
    label.classList.toggle('at-once', inSight);
    label.classList.toggle('shown', shown);
    if (!shown) return;
    const words = label.firstChild!;
    if (words.textContent !== text) words.textContent = text;
    label.style.transform = `translateY(${Math.min(0, push)}px)`;
  }

  private hide(day: Element | undefined): void {
    if (day === this.under) return;
    this.under?.classList.remove('under');
    day?.classList.add('under');
    this.under = day;
  }
}

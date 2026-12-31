import { isCalm, timeOf } from './pace.ts';

/**
 * Takes an area to where the keys send it. Each one adds to the way that is left, so none is lost,
 * and what else scrolls meanwhile, as the wheel, adds to it too. Of a long way only the end is drawn.
 */
class Steps {
  private readonly area: HTMLElement;
  private readonly onMoved: () => void;
  private left = 0;
  private next = 0;
  private before = 0;

  constructor(area: HTMLElement, onMoved: () => void) {
    this.area = area;
    this.onMoved = onMoved;
  }

  by(way: number): void {
    const { scrollTop, scrollHeight, clientHeight: view } = this.area;
    // Past an end there is nothing to go back from.
    const left = Math.min(
      scrollHeight - view - scrollTop,
      Math.max(-scrollTop, this.left + way),
    );
    const drawn = isCalm() ? 0 : Math.min(view, Math.max(-view, left));
    this.left = drawn;
    if (left !== drawn) this.go(left - drawn);
    if (!drawn || this.next) return;
    this.before = 0;
    this.next = requestAnimationFrame(this.follow);
  }

  readonly stop = (): void => {
    cancelAnimationFrame(this.next);
    this.next = this.left = 0;
  };

  private go(by: number): void {
    this.area.scrollTop += by;
    this.onMoved();
  }

  /** Each frame goes a part of the way that is left, in whole px, as the area does. */
  private readonly follow = (now: number): void => {
    const passed = this.before ? now - this.before : 1000 / 60;
    this.before = now;
    const time = timeOf(this.area, '--time-photo-back');
    const part = this.left * (1 - Math.exp((-4 * passed) / time));
    const by = Math.sign(part) * Math.max(1, Math.round(Math.abs(part)));
    const arrives = Math.abs(this.left) <= 1;
    this.left -= arrives ? this.left : by;
    this.next = arrives ? 0 : requestAnimationFrame(this.follow);
    this.go(by);
  };
}

/**
 * The keys that scroll what is read, wherever the keyboard is in the viewer, until `signal`. The
 * returned function ends a movement of theirs, before something else goes to a place.
 */
export function hearScroll(
  area: HTMLElement,
  signal: AbortSignal,
  onMoved = () => {},
): () => void {
  const steps = new Steps(area, onMoved);
  signal.addEventListener('abort', steps.stop);
  const onKeyDown = (event: KeyboardEvent) => {
    const { target, key } = event;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // With the arrows it selects.
    if (event.shiftKey && key !== ' ') return;
    if (!(target instanceof Element)) return;
    if (target !== document.body && !area.closest('dialog')!.contains(target))
      return;
    // In a box of one line the others are of what is written.
    if (target.matches('input') && !/^(Page|Arrow)(Up|Down)$/.test(key)) return;
    // To the sides the area goes by itself, once it has the keyboard.
    if (key === 'ArrowLeft' || key === 'ArrowRight')
      return area.focus({ preventScroll: true });
    // A button does what it says.
    if (key === ' ' && target.closest('button')) return;
    const view = area.clientHeight;
    const by = {
      ArrowUp: -40,
      ArrowDown: 40,
      PageUp: -0.9 * view,
      PageDown: 0.9 * view,
      ' ': (event.shiftKey ? -0.9 : 0.9) * view,
      Home: -area.scrollHeight,
      End: area.scrollHeight,
    }[key];
    if (by === undefined) return;
    // By itself the area moves in steps, and a key that comes during them is lost.
    event.preventDefault();
    steps.by(by);
  };
  window.addEventListener('keydown', onKeyDown, { signal });
  return steps.stop;
}

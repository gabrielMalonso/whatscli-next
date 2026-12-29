/** How long it stays after the last movement. */
const linger = 1000;

/** How long the thumb is in its track, and how far from the start. */
export function thumbOf(
  { view, full, at }: { view: number; full: number; at: number },
  track: number,
  least: number,
): { length: number; slide: number } {
  const length = Math.min(track, Math.max(least, (track * view) / full));
  // A Mac goes past the ends for a moment.
  const part = Math.min(1, Math.max(0, at / (full - view)));
  return { length, slide: part * (track - length) };
}

/** Whether it scrolls now. A pixel is what rounding can take. */
const scrolls = (element: Element): boolean =>
  element.scrollHeight - element.clientHeight > 1 &&
  /auto|scroll/.test(getComputedStyle(element).overflowY);

/** The bar of one area, in the document only while it is seen. */
class Bar {
  /** The pointer is on the thumb, or drags it. */
  private over = false;
  /** The pointer is on the bar, which then stays. */
  private near = false;
  private shown = false;
  private timer = 0;
  private place = { x: 0, y: 0 };
  /** Where the thumb is in the window, and how far it can go. */
  private thumbAt = { start: 0, length: 0, room: 0 };
  private readonly element = document.createElement('scroll-bar');
  private readonly thumb = document.createElement('i');
  /** What the style sheets say, once: the room before and after the thumb, and its least length. */
  private readonly ends: number;
  private readonly least: number;
  private readonly sizes = new ResizeObserver(() => this.measure());
  readonly area: HTMLElement;
  private readonly onGone: () => void;

  constructor(area: HTMLElement, onGone: () => void) {
    this.area = area;
    this.onGone = onGone;
    this.element.ariaHidden = 'true';
    this.element.append(this.thumb);
    // Beside the area, so it is under whatever opens over it. A window that scrolls whole is
    // over all that is beside it.
    if (area instanceof HTMLDialogElement) area.append(this.element);
    else area.after(this.element);
    this.ends = parseFloat(getComputedStyle(this.element).paddingTop);
    this.least = parseFloat(getComputedStyle(this.thumb).minHeight);
    this.sizes.observe(area);
  }

  /** Reads all, and then writes: at most once in each frame in which something moved. */
  measure(): void {
    const { area, element, thumb, place } = this;
    const { clientHeight: view, scrollHeight: full, scrollTop: at } = area;
    if (!area.isConnected || full - view <= 1) return this.remove();
    const outer = area.getBoundingClientRect();
    const own = element.getBoundingClientRect();
    const { ends, least } = this;
    const { length, slide } = thumbOf(
      { view, full, at },
      view - 2 * ends,
      least,
    );
    const right = outer.left + area.clientLeft + area.clientWidth;
    const top = outer.top + area.clientTop;
    // From where it is, so what it is placed from does not matter.
    place.x += right - own.right;
    place.y += top - own.top;
    this.thumbAt = {
      start: top + ends + slide,
      length,
      room: view - 2 * ends - length,
    };
    element.style.translate = `${place.x}px ${place.y}px`;
    element.style.height = `${view}px`;
    thumb.style.height = `${length}px`;
    thumb.style.translate = `0 ${slide}px`;
  }

  /** Something moved. Where the pointer is does not count for a scroll. */
  wake(pointer?: PointerEvent): void {
    if (!this.shown || pointer) {
      this.measure();
      if (!this.element.isConnected) return;
      this.shown = true;
      this.element.classList.add('shown');
    }
    if (pointer) {
      this.near = this.isUnder(pointer);
      this.lift(this.near && this.sideOf(pointer) === 0);
    }
    this.wait();
  }

  /** The pointer went elsewhere. */
  leave(): void {
    if (!this.near) return;
    this.near = false;
    this.lift(false);
    this.wait();
  }

  isUnder({ clientX, clientY }: PointerEvent): boolean {
    if (!this.shown) return false;
    const { left, right, top, bottom } = this.element.getBoundingClientRect();
    return (
      clientX >= left && clientX < right && clientY >= top && clientY < bottom
    );
  }

  /** Before the thumb, on it, or after it. */
  sideOf({ clientY }: PointerEvent): -1 | 0 | 1 {
    const { start, length } = this.thumbAt;
    return clientY < start ? -1 : clientY >= start + length ? 1 : 0;
  }

  /** As the bar of the system: almost a whole view, so a line stays in sight. */
  page(side: -1 | 1): void {
    this.area.scrollTop += side * this.area.clientHeight * 0.9;
  }

  /**
   * Drags the thumb: each call takes where the pointer is. What scrolls can grow meanwhile, or
   * be put elsewhere by the app, as when older messages come. It then goes on from there.
   */
  drag(from: PointerEvent): (to: PointerEvent) => void {
    const { area } = this;
    const state = (event: PointerEvent) => ({
      pointer: event.clientY,
      at: area.scrollTop,
      room: area.scrollHeight - area.clientHeight,
    });
    let held = state(from);
    let last = { event: from, at: held.at };
    return (to) => {
      const now = state(last.event);
      if (now.room !== held.room || Math.abs(now.at - last.at) > 1) held = now;
      const by = to.clientY - held.pointer;
      if (this.thumbAt.room > 0)
        area.scrollTop = held.at + (by * held.room) / this.thumbAt.room;
      last = { event: to, at: area.scrollTop };
      this.measure();
    };
  }

  private lift(over: boolean): void {
    if (over === this.over) return;
    this.over = over;
    this.element.classList.toggle('over', over);
    // A text box has the pointer of text also there.
    this.area.style.cursor = over ? 'default' : '';
  }

  private wait(): void {
    clearTimeout(this.timer);
    if (!this.near) this.timer = window.setTimeout(() => this.hide(), linger);
  }

  private hide(): void {
    this.shown = false;
    this.element.classList.remove('shown');
    // None when the person asked for less motion.
    void Promise.allSettled(
      this.element.getAnimations().map(({ finished }) => finished),
    ).then(() => {
      if (!this.shown) this.remove();
    });
  }

  private remove(): void {
    clearTimeout(this.timer);
    this.shown = false;
    this.lift(false);
    this.sizes.disconnect();
    this.element.remove();
    this.onGone();
  }
}

/**
 * Draws the bar of everything that scrolls in the window, over it: the style sheets hide those of
 * the system, which take room. The wheel, the trackpad and the keys still scroll by themselves,
 * and never touch the bar: it lets every event through, and only a press on it is taken here.
 */
export function drawScrollbars(): void {
  const bars = new Map<Element, Bar>();
  const scrolled = new Set<HTMLElement>();
  let pointer: PointerEvent | null = null;
  let under: Bar | undefined;
  let drag: ((to: PointerEvent) => void) | null = null;
  let taken = false;
  let frame = 0;

  const barOf = (area: HTMLElement): Bar | undefined => {
    const known = bars.get(area);
    if (known) return known;
    if (!scrolls(area)) return undefined;
    const bar = new Bar(area, () => {
      bars.delete(area);
      if (under === bar) under = undefined;
    });
    bars.set(area, bar);
    return bar;
  };
  const barAt = (
    target: EventTarget | null,
    of: (area: HTMLElement) => Bar | undefined,
  ): Bar | undefined => {
    let element = target instanceof Element ? target : null;
    for (; element; element = element.parentElement) {
      const bar = element instanceof HTMLElement && of(element);
      if (bar) return bar;
    }
    return undefined;
  };
  const draw = (): void => {
    frame = 0;
    for (const area of scrolled) {
      const bar = barOf(area);
      bar?.measure();
      if (bars.has(area)) bar?.wake();
    }
    scrolled.clear();
    if (!pointer) return;
    if (drag) drag(pointer);
    else {
      const bar = barAt(pointer.target, barOf);
      if (bar !== under) under?.leave();
      under = bar;
      bar?.wake(pointer);
    }
    pointer = null;
  };
  const ask = (): void => {
    frame ||= requestAnimationFrame(draw);
  };
  const listen = <Name extends keyof WindowEventMap>(
    names: readonly Name[],
    listener: (event: WindowEventMap[Name]) => void,
  ): void => {
    for (const name of names)
      addEventListener(name, listener, { capture: true });
  };

  listen(['scroll'], ({ target }) => {
    if (!(target instanceof HTMLElement)) return;
    scrolled.add(target);
    ask();
  });
  // It was measured on its way, and stands still now.
  listen(['animationend'], ({ target }) => {
    if (!(target instanceof HTMLElement) || !bars.has(target)) return;
    scrolled.add(target);
    ask();
  });
  listen(['pointermove'], (event) => {
    pointer = event;
    ask();
  });
  listen(['pointerout'], ({ relatedTarget }) => {
    if (relatedTarget || drag) return;
    pointer = null;
    under?.leave();
    under = undefined;
  });
  listen(['pointerdown'], (event) => {
    taken = false;
    if (event.button !== 0 || event.pointerType === 'touch') return;
    const bar = barAt(event.target, (area) => bars.get(area));
    if (!bar?.isUnder(event)) return;
    bar.measure();
    taken = true;
    event.preventDefault();
    event.stopPropagation();
    const side = bar.sideOf(event);
    if (side) return bar.page(side);
    drag = bar.drag(event);
    // Also outside the window.
    bar.area.setPointerCapture(event.pointerId);
  });
  listen(['pointerup', 'pointercancel', 'lostpointercapture'], (event) => {
    if (!drag) return;
    drag = null;
    pointer = event as PointerEvent;
    ask();
  });
  // What is under the bar hears nothing of the press, and the keyboard stays where it was.
  listen(['mousedown', 'click', 'dblclick'], (event) => {
    // A key that clicks has no count.
    if (!taken || !event.detail) return;
    event.preventDefault();
    event.stopPropagation();
  });
}

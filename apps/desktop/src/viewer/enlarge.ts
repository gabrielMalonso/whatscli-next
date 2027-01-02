import { mac } from '../conversation/typing.ts';

/** How a photo is drawn, from the one that fits: so many times as large, and moved, in px. */
export type View = { scale: number; x: number; y: number };
export const fitted: View = { scale: 1, x: 0, y: 0 };

/** One direction: where the photo that fits starts in its frame, how long it is, and the frame. */
type Side = { start: number; size: number; room: number };
export type Stage = { across: Side; down: Side; most: number };
type Point = { x: number; y: number };

const clamp = (value: number, least: number, most: number): number =>
  Math.min(most, Math.max(least, value));

/** Five times, or all the pixels of the file when they are more. */
export const mostOf = (shown: number, real: number): number =>
  Math.max(5, real / shown);

/**
 * Its edges never come inside the frame. While it is smaller than that, they never leave it, and
 * it covers the place where it fits. So it never jumps, neither when it fills the frame nor when it
 * is back.
 */
function hold({ start, size, room }: Side, scale: number, moved: number) {
  const atStart = -start;
  const atEnd = room - start - size * scale;
  return atEnd < atStart
    ? clamp(moved, atEnd, atStart)
    : clamp(moved, Math.max(atStart, size - size * scale), Math.min(atEnd, 0));
}

/** The nearest view that the edges and the limits allow. */
export function within(stage: Stage, { scale, x, y }: View): View {
  const held = clamp(scale, 1, stage.most);
  if (held === 1) return fitted;
  return {
    scale: held,
    x: hold(stage.across, held, x),
    y: hold(stage.down, held, y),
  };
}

/** As large as `scale` says, with what is at a point of the frame still there. */
export function zoomed(
  stage: Stage,
  view: View,
  scale: number,
  { x, y }: Point,
): View {
  const held = clamp(scale, 1, stage.most);
  const by = held / view.scale;
  const moved = (point: number, { start }: Side, was: number) =>
    (point - start) * (1 - by) + was * by;
  return within(stage, {
    scale: held,
    x: moved(x, stage.across, view.x),
    y: moved(y, stage.down, view.y),
  });
}

/** What the wheel does in one event, however far a fast one says that it went. */
export const turnOf = (delta: number): number =>
  Math.exp(-clamp(delta, -60, 60) / 300);

const steps: Partial<Record<string, number>> = {
  '+': 1.25,
  // The same key without Shift.
  '=': 1.25,
  '-': 1 / 1.25,
  '0': 0,
};
/** What a key multiplies the size by, or undefined when it is not one of the zoom. */
export const stepOf = ({
  key,
  ctrlKey,
  metaKey,
  altKey,
}: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>):
  number | undefined =>
  !altKey && ctrlKey !== mac && metaKey === mac ? steps[key] : undefined;

/** With two clicks. */
const closer = 2.5;
/** How far the mouse goes, in px, before a click is a drag. */
const slack = 3;
/** And how far a hand shakes, in px, in one of two clicks on a photo that follows the mouse. */
const shake = 8;
/** The wheel goes on by itself for a while: this long without it, in ms, starts another turn. */
const pauseMs = 60;

/** Whether the last click on the photo, or on its preview, waits for a second one. */
export type Waits = { current: boolean };
/**
 * Whether a click is the second of two. Each two in a row are, also when more came before them,
 * as the one that opened the photo: WebKit says `dblclick` only of the first two.
 */
export function isSecond(waits: Waits, { detail }: { detail: number }) {
  const second = detail > 1 && waits.current;
  waits.current = !second;
  return second;
}

export type Zoom = {
  /** So many times as large, around the middle; 0 is the size that fits. */
  by: (factor: number) => void;
  end: () => void;
};

/** What the wheel, a pinch and the keys enlarge. */
export type Enlarging = {
  /** The wheel moves it, and does not scroll. */
  readonly isOn: boolean;
  /** Around the pointer, or the middle; 0 is the size that fits. */
  zoomBy: (factor: number, at?: MouseEvent) => void;
  zoomTo: (scale: number, at?: MouseEvent, atOnce?: boolean) => void;
  move: (right: number, down: number) => void;
  /** Where it is, also on its way to another size. */
  stop: () => { scale: number };
};

/** The wheel, a pinch and the keys, over all of the viewer. */
export function hearZoom(
  viewer: HTMLElement,
  enlarged: Enlarging,
  signal: AbortSignal,
): void {
  const now = { signal, passive: false, capture: true };

  let turnedAt = -Infinity;
  /** What this turn of the wheel does until it stops, also after the key of the zoom is let go. */
  let turn: 'zoom' | 'nothing' | null = null;
  const onWheel = (event: WheelEvent) => {
    const { deltaX, deltaY, timeStamp } = event;
    if (timeStamp - turnedAt > pauseMs) turn = null;
    turnedAt = timeStamp;
    const zooms = event.ctrlKey || (mac && event.metaKey);
    if (!zooms && !enlarged.isOn && !turn) return;
    event.preventDefault();
    if (turn === 'nothing') return;
    if (zooms) {
      turn = 'zoom';
      enlarged.zoomBy(turnOf(deltaY), event);
    } else if (!turn) enlarged.move(deltaX, deltaY);
  };
  viewer.addEventListener('wheel', onWheel, now);

  // A pinch on the trackpad of a Mac. WebKitGTK tells the page of none.
  let pinched = 1;
  const onPinch = (event: Event) => {
    event.preventDefault();
    const pinch = event as MouseEvent & { scale: number };
    if (event.type === 'gesturestart') pinched = enlarged.stop().scale;
    else enlarged.zoomTo(pinched * pinch.scale, pinch, true);
  };
  viewer.addEventListener('gesturestart', onPinch, now);
  viewer.addEventListener('gesturechange', onPinch, now);

  // On the window, which hears it first: the zoom of the app leaves what was taken here.
  const onKeyDown = (event: KeyboardEvent) => {
    const step = stepOf(event);
    if (step === undefined) return;
    event.preventDefault();
    // What the wheel still brings by itself does not undo it.
    turn = 'nothing';
    enlarged.zoomBy(step);
  };
  window.addEventListener('keydown', onKeyDown, now);
}

/**
 * Lets the person enlarge an open photo, and move it then, until its `end`. It draws straight on
 * the photo, and writes in `percent` how large it is, so nothing is rendered while it moves.
 * `grow.ts` takes it back to the conversation from wherever it is.
 */
export function enlarge(
  photo: HTMLImageElement,
  percent: HTMLElement,
  waits: Waits,
): Zoom {
  const listening = new AbortController();
  const { signal } = listening;
  const enlarged = new Enlarged(photo, percent);
  const viewer = photo.closest('dialog')!;
  hearZoom(viewer, enlarged, signal);

  // Esc. Before the viewer itself, which closes.
  const onCancel = (event: Event) => {
    if (!enlarged.isOn) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    enlarged.zoomBy(0);
  };
  viewer.addEventListener('cancel', onCancel, { signal, capture: true });

  followMouse(photo, viewer, enlarged, waits, signal);
  const observer = new ResizeObserver(() => enlarged.move(0, 0, true));
  observer.observe(photo.parentElement!);
  return {
    by: (factor) => enlarged.zoomBy(factor),
    end: () => {
      listening.abort();
      observer.disconnect();
      enlarged.end();
    },
  };
}

/** Two clicks on the photo, and a drag of an enlarged one, which is not a click that closes it. */
function followMouse(
  photo: HTMLImageElement,
  viewer: HTMLDialogElement,
  enlarged: Enlarged,
  waits: Waits,
  signal: AbortSignal,
): void {
  /** Where the button went down, and where it is now. */
  let from: Point | null = null;
  let last: Point | null = null;
  /** How far it went from there, in px. */
  let far = 0;
  const onMouseDown = (event: MouseEvent) => {
    const { button, ctrlKey, target, clientX: x, clientY: y } = event;
    from = null;
    far = 0;
    if (button !== 0 || ctrlKey) return;
    if ((target as Element).closest('button, header, .bar, .others, .toasts'))
      return;
    from = last = { x, y };
    if (!enlarged.isOn) return;
    // Neither the system's own drag of a picture, nor a selection.
    event.preventDefault();
    viewer.toggleAttribute('data-held', true);
  };
  viewer.addEventListener('mousedown', onMouseDown, { signal });
  const onMouseMove = ({ buttons, clientX: x, clientY: y }: MouseEvent) => {
    if (!from || !last) return;
    if (!(buttons & 1)) return letGo();
    const held = viewer.hasAttribute('data-held');
    const begins = far <= slack;
    far = Math.max(far, Math.hypot(x - from.x, y - from.y));
    if (far <= slack) return;
    if (held) {
      if (begins) enlarged.stop();
      enlarged.move(last.x - x, last.y - y, true);
    }
    last = { x, y };
  };
  const letGo = () => {
    from = null;
    viewer.toggleAttribute('data-held', false);
  };
  window.addEventListener('mousemove', onMouseMove, { signal });
  window.addEventListener('mouseup', letGo, { signal });
  signal.addEventListener('abort', letGo);
  const onClick = (event: MouseEvent) => {
    if (event.target !== photo || (enlarged.isOn && far > shake))
      waits.current = false;
    else if (isSecond(waits, event))
      enlarged.zoomTo(enlarged.isOn ? 1 : closer, event);
    // Also the one that `titlebar.ts` sends later. One on a button is of a key.
    if (far > slack && !(event.target as Element).closest('button'))
      event.stopPropagation();
  };
  viewer.addEventListener('click', onClick, { signal, capture: true });
}

/** An open photo, which follows the size and the place that the person gives it. */
class Enlarged implements Enlarging {
  private readonly photo: HTMLImageElement;
  /** Around the photo, between the buttons: what is behind those can always come from there. */
  private readonly frame: HTMLElement;
  private readonly viewer: HTMLElement;
  private readonly percent: HTMLElement;
  /** On screen, and where that goes. */
  private drawn = fitted;
  private wanted = fitted;
  private next = 0;
  private before = 0;

  constructor(photo: HTMLImageElement, percent: HTMLElement) {
    this.photo = photo;
    this.percent = percent;
    this.frame = photo.parentElement!;
    this.viewer = photo.closest('dialog')!;
  }

  get isOn(): boolean {
    return this.wanted !== fitted;
  }

  /** Around the pointer, or the middle. */
  zoomBy(factor: number, at?: MouseEvent): void {
    this.zoomTo(this.wanted.scale * factor, at);
  }

  zoomTo(scale: number, at?: MouseEvent, atOnce = false): void {
    const { photo, frame } = this;
    if (!photo.naturalWidth) return;
    const { left, top } = frame.getBoundingClientRect();
    const point = at
      ? { x: at.clientX - left, y: at.clientY - top }
      : { x: frame.clientWidth / 2, y: frame.clientHeight / 2 };
    this.go(zoomed(this.stage(), this.wanted, scale, point), atOnce);
  }

  /** As a scroll: the photo goes the other way. */
  move(right: number, down: number, atOnce = false): void {
    if (!this.isOn) return;
    const { scale, x, y } = this.wanted;
    this.go(within(this.stage(), { scale, x: x - right, y: y - down }), atOnce);
  }

  /** Where it is, also on its way to another place. */
  stop(): View {
    this.go(this.drawn, true);
    return this.drawn;
  }

  end(): void {
    this.go(fitted, true);
  }

  /** In the measures of the page, which what is drawn larger does not change. */
  private stage(): Stage {
    const { photo, frame } = this;
    return {
      across: {
        start: photo.offsetLeft,
        size: photo.offsetWidth,
        room: frame.clientWidth,
      },
      down: {
        start: photo.offsetTop,
        size: photo.offsetHeight,
        room: frame.clientHeight,
      },
      most: mostOf(photo.offsetWidth, photo.naturalWidth),
    };
  }

  private go(view: View, atOnce: boolean): void {
    this.wanted = view;
    this.percent.textContent = `${Math.round(view.scale * 100)}%`;
    if (atOnce || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      cancelAnimationFrame(this.next);
      this.next = 0;
      this.draw(view);
    } else if (!this.next) {
      this.before = 0;
      this.next = requestAnimationFrame(this.follow);
    }
  }

  /**
   * Each frame goes a part of the way that is left. So the steps of a wheel become one movement,
   * and what is under the pointer stays there all along, which a line between two views keeps.
   */
  private readonly follow = (now: number): void => {
    const { drawn, wanted } = this;
    // In seconds, of the pace that the person chose: see `.viewer figure img`.
    const time = parseFloat(getComputedStyle(this.photo).transitionDuration);
    const passed = this.before ? (now - this.before) / 1000 : 1 / 60;
    this.before = now;
    const part = 1 - Math.exp((-4 * passed) / time);
    const between = (from: number, to: number) => from + (to - from) * part;
    const view = {
      scale: between(drawn.scale, wanted.scale),
      x: between(drawn.x, wanted.x),
      y: between(drawn.y, wanted.y),
    };
    const left = Math.max(
      Math.abs(wanted.scale - view.scale) * this.photo.offsetWidth,
      Math.abs(wanted.x - view.x),
      Math.abs(wanted.y - view.y),
    );
    const arrives = left < 0.3;
    this.next = arrives ? 0 : requestAnimationFrame(this.follow);
    this.draw(arrives ? wanted : view);
  };

  private draw(view: View): void {
    this.drawn = view;
    const { scale, x, y } = view;
    this.photo.style.transform =
      view === fitted ? '' : `translate(${x}px, ${y}px) scale(${scale})`;
    this.viewer.toggleAttribute('data-enlarged', view !== fitted);
  }
}

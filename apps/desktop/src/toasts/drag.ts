/** How far, in px, a toast is dragged before it leaves, or how fast, in px for each ms. */
const enough = 45;
const fast = 0.11;
/** A click also moves a little, and quickly. */
const slack = 10;

type Pull = { x: number; y: number };
/** 1 for the foot of the window, and -1 for its top. */
export type Edge = 1 | -1;

/** Where it does not leave, it follows less and less. */
const resisted = (by: number): number => by / (1.5 + Math.abs(by) / 20);

/**
 * How far a toast goes with the pointer: to one side, or back to the edge that it came from,
 * whichever began.
 */
export const pulled = (by: Pull, sideways: boolean, edge: Edge): Pull =>
  sideways
    ? { x: by.x, y: 0 }
    : { x: 0, y: by.y * edge > 0 ? by.y : resisted(by.y) };

/** Whether it leaves when it is let go there, after so many ms. */
export function leaves({ x, y }: Pull, edge: Edge, ms: number): boolean {
  const far = x ? Math.abs(x) : y * edge;
  return far >= enough || (far >= slack && far / Math.max(ms, 1) > fast);
}

/**
 * From a press on a toast: it follows the pointer, and once let go it leaves to that side, or goes
 * back. `onHeld` hears when that begins and ends.
 */
export function drag(
  press: PointerEvent,
  toast: HTMLElement,
  edge: Edge,
  onHeld: (held: boolean) => void,
  onLeave: () => void,
): void {
  const ends = new AbortController();
  const { signal } = ends;
  let sideways: boolean | null = null;
  let pull: Pull = { x: 0, y: 0 };
  const draw = (): void => {
    toast.style.setProperty('--x', `${pull.x}px`);
    toast.style.setProperty('--y', `${pull.y}px`);
  };
  const end = (left: boolean): void => {
    ends.abort();
    delete toast.dataset.held;
    onHeld(false);
    if (left) {
      // Its picture goes on to that side: see toasts.css.
      toast.style.setProperty('--fling', `${Math.sign(pull.x)}`);
      return onLeave();
    }
    pull = { x: 0, y: 0 };
    draw();
  };
  toast.setPointerCapture(press.pointerId);
  onHeld(true);
  toast.addEventListener(
    'pointermove',
    ({ clientX, clientY }) => {
      const by = { x: clientX - press.clientX, y: clientY - press.clientY };
      if (sideways === null) {
        if (Math.hypot(by.x, by.y) < 2) return;
        sideways = Math.abs(by.x) > Math.abs(by.y);
        toast.dataset.held = '';
      }
      pull = pulled(by, sideways, edge);
      draw();
    },
    { signal },
  );
  toast.addEventListener(
    'pointerup',
    ({ timeStamp }) => end(leaves(pull, edge, timeStamp - press.timeStamp)),
    { signal },
  );
  toast.addEventListener('pointercancel', () => end(false), { signal });
}

/**
 * From a press on a button of a toast: letting go is a click on it, also when the toast went from
 * under the mouse meanwhile, as when it still comes in or makes room for a menu. Whoever moves the
 * mouse away before takes the press back, as on any button.
 */
export function hold(press: PointerEvent, button: HTMLElement): void {
  const ends = new AbortController();
  const { signal } = ends;
  // The click then goes to the button, wherever the mouse is let go.
  button.setPointerCapture(press.pointerId);
  button.addEventListener(
    'click',
    (click) => {
      const { clientX: x, clientY: y, detail } = click;
      const { left, right, top, bottom } = button.getBoundingClientRect();
      const isOver = x >= left && x <= right && y >= top && y <= bottom;
      const isNear = Math.hypot(x - press.clientX, y - press.clientY) <= slack;
      // The keyboard has no place.
      if (detail && !isOver && !isNear) click.stopPropagation();
    },
    { signal, once: true },
  );
  // Without a click, the next one is not of this press.
  for (const end of ['pointercancel', 'pointerdown'])
    button.addEventListener(end, () => ends.abort(), { signal });
}

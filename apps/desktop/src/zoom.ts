import type { Zoom } from './bridge.ts';
import { composing, mac } from './conversation/typing.ts';

/** How large the window draws everything, in hundredths, as a browser does. */
export const zooms: readonly Zoom[] = [80, 90, 100, 110, 125, 150];

/** One step larger or smaller, or the same at the end. */
export const zoomBy = (now: Zoom, step: 1 | -1): Zoom =>
  zooms[zooms.indexOf(now) + step] ?? now;

/**
 * The zoom that a key asks for: Cmd, or Ctrl elsewhere, with +, − or 0, also those of the numeric
 * keypad. The key of + writes = without Shift, as in Brazil and in the United States.
 */
export function zoomOf(
  {
    key,
    ctrlKey,
    metaKey,
    altKey,
  }: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>,
  now: Zoom,
): Zoom | null {
  if (altKey || (mac ? !metaKey || ctrlKey : !ctrlKey || metaKey)) return null;
  if (key === '+' || key === '=') return zoomBy(now, 1);
  if (key === '-') return zoomBy(now, -1);
  return key === '0' ? 100 : null;
}

/**
 * Before a menu or a window keeps the key for itself. An open photo has a zoom of its own: it hears
 * the key sooner, in the capture of `window`, and takes it with `preventDefault`.
 */
export function followZoom(now: () => Zoom, set: (zoom: Zoom) => void): void {
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.defaultPrevented || composing(event)) return;
      const wanted = zoomOf(event, now());
      if (wanted === null) return;
      event.preventDefault();
      if (wanted !== now()) set(wanted);
    },
    { capture: true },
  );
}

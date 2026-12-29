import { dragWindow, zoomWindow } from './bridge.ts';

/** Where nothing is but the window itself. */
const bare = '.layout, .accounts, .place, .chats, .settings';
const bars =
  '.details > h1, .list > header, .conversation > header, .panel > header, .settings header, .viewer > header';
/** What the mouse does something else with, in those bars. */
const taken = 'button, input, .conversation > header :is(h2, .detail)';
const isBar = (target: EventTarget | null): boolean =>
  document.documentElement.classList.contains('window-buttons') &&
  target instanceof Element &&
  (target.matches(bare) || (!!target.closest(bars) && !target.closest(taken)));
/** How far the mouse goes, in px, before a click is a drag. */
const slack = 3;

/**
 * Without the title bar of macOS, the top of each part of the window drags it, and two
 * clicks there zoom it. Not with Tauri's own attribute, which starts at once: on a Mac, a click
 * on the bar of a chat could then no longer open its details. Linux has its title bar, and
 * nothing here runs.
 */
export function beTitleBar(): void {
  let from: MouseEvent | null = null;
  let dragged = false;
  addEventListener('mousedown', (event) => {
    from = null;
    dragged = false;
    const { target, button, ctrlKey } = event;
    if (button !== 0 || ctrlKey || !isBar(target)) return;
    // No text is selected on the way, and the keyboard stays where it is.
    event.preventDefault();
    const selection = getSelection();
    if (selection?.type === 'Range') selection.removeAllRanges();
    from = event;
  });
  addEventListener('mousemove', ({ buttons, clientX, clientY }) => {
    if (!from) return;
    if (!(buttons & 1)) from = null;
    else if (
      Math.hypot(clientX - from.clientX, clientY - from.clientY) > slack
    ) {
      from = null;
      dragged = true;
      void dragWindow();
    }
  });
  addEventListener('mouseup', () => (from = null));
  // The end of a drag is not a click, if macOS says it at all. One without a detail is of a key.
  addEventListener(
    'click',
    (event) => {
      if (dragged && event.detail) event.stopPropagation();
    },
    { capture: true },
  );
  addEventListener('dblclick', ({ target }) => {
    if (!dragged && isBar(target)) void zoomWindow();
  });
}

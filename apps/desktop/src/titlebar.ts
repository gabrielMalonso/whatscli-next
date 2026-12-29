import { dragWindow, zoomWindow } from './bridge.ts';

/** Where nothing is but the window itself. */
const bare = '.layout, .accounts, .place, .chats, .settings';
const bars =
  '.details > h1, .list > header, .conversation > header, .panel > header, .settings header, .viewer > header';
/** What the mouse does something else with, in those bars. */
const taken = 'button, input, .conversation > header :is(h2, .detail)';
/** These are as high as the window, so only their top counts, as high as the bars beside them. */
const tall = '.welcome, .details, .viewer';
const isBar = ({ target, clientY }: MouseEvent): boolean => {
  const root = document.documentElement;
  if (!root.classList.contains('window-buttons')) return false;
  if (!(target instanceof Element)) return false;
  if (target.matches(tall))
    return (
      clientY < parseFloat(getComputedStyle(root).getPropertyValue('--bar'))
    );
  return (
    target.matches(bare) || (!!target.closest(bars) && !target.closest(taken))
  );
};
/** How far the mouse goes, in px, before a click is a drag. */
const slack = 3;
/** How long a click waits for a second one, in ms. */
const pauseMs = 300;

/**
 * Without the title bar of macOS, the top of each part of the window drags it, and two
 * clicks there zoom it. Not with Tauri's own attribute, which starts at once: on a Mac, a click
 * on the bar of a chat could then no longer open its details. Linux has its title bar, and
 * nothing here runs.
 */
export function beTitleBar(): void {
  let from: MouseEvent | null = null;
  let dragged = false;
  let held: ReturnType<typeof setTimeout> | undefined;
  addEventListener('mousedown', (event) => {
    from = null;
    dragged = false;
    clearTimeout(held);
    if (event.button !== 0 || event.ctrlKey || !isBar(event)) return;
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
  // The end of a drag is not a click, if macOS says it at all. The first of two would open the
  // details of a chat, or close a photo, so it waits. One without a detail is of a key, or waited.
  addEventListener(
    'click',
    (event) => {
      const { target, detail } = event;
      if (!detail || !(dragged || isBar(event))) return;
      event.stopPropagation();
      if (dragged || detail > 1) return;
      held = setTimeout(
        () => target!.dispatchEvent(new MouseEvent('click', { bubbles: true })),
        pauseMs,
      );
    },
    { capture: true },
  );
  addEventListener('dblclick', (event) => {
    if (!dragged && isBar(event)) void zoomWindow();
  });
}

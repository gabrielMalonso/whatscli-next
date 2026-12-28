import type { RefObject } from 'react';

const mac = navigator.platform.startsWith('Mac');

/** Whether a key writes something, alone or with the next one, as an accent does. */
const writes = (event: KeyboardEvent): boolean =>
  (Array.from(event.key).length === 1 || event.key === 'Dead') &&
  !event.ctrlKey &&
  !event.metaKey &&
  // On a Mac, Option writes other characters.
  (mac || !event.altKey);

/**
 * A click on the messages leaves the keyboard with the text box. The first key would be too late
 * for an accent: the system composes it only when a box has the keyboard before it. Selected text
 * stays selected, to be copied.
 */
export function clickedAround(
  box: RefObject<HTMLTextAreaElement | null>,
  target: EventTarget,
): void {
  if (
    target instanceof Element &&
    !target.closest('button, input, textarea, dialog, [role=menu]') &&
    getSelection()?.isCollapsed !== false
  )
    box.current?.focus({ preventScroll: true });
}

/**
 * Gives the text box the keyboard before a key does its work, so what is typed with a message or
 * its button in focus enters the box, at its caret. Nothing is taken from another box, a menu, or
 * what is open over the conversation.
 */
export function typeInto(box: HTMLTextAreaElement, event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing || !writes(event)) return;
  if (document.querySelector('dialog[open], [role=menu]')) return;
  const active = document.activeElement;
  const button = active instanceof HTMLButtonElement;
  if (button && event.key === ' ') return;
  if (
    !active ||
    active === document.body ||
    ((button || active.matches('.area')) &&
      active.closest('.conversation')?.contains(box))
  )
    box.focus();
}

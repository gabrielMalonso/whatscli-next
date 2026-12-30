import type { RefObject } from 'react';

// eslint-disable-next-line @typescript-eslint/no-deprecated -- WebKit has no `userAgentData`, which took its place.
export const mac = navigator.platform.startsWith('Mac');
/** Before the name of a key that is pressed with it. */
export const command = mac ? '⌘' : 'Ctrl+';

/** Whether a key belongs to an accent or another input method still being typed. */
export const composing = (event: KeyboardEvent): boolean =>
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- In WebKit, 229 is the only sign of it in the key that ends the composition.
  event.isComposing || event.keyCode === 229;

/**
 * Whether a key sends what is written: Enter, or, when Enter only breaks the line, Enter with ⌘,
 * which is Ctrl on Linux.
 */
export const sends = (
  {
    key,
    shiftKey,
    altKey,
    ctrlKey,
    metaKey,
  }: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>,
  enterSends: boolean,
  onMac = mac,
): boolean =>
  key === 'Enter' &&
  !shiftKey &&
  !altKey &&
  ctrlKey === (!enterSends && !onMac) &&
  metaKey === (!enterSends && onMac);

/** Whether a key writes something, alone or with the next one, as an accent does. */
const writes = (event: KeyboardEvent): boolean =>
  (Array.from(event.key).length === 1 || event.key === 'Dead') &&
  !event.ctrlKey &&
  !event.metaKey &&
  // On a Mac, Option writes other characters.
  (mac || !event.altKey);

/** How far each key scrolls, as the web view does when the messages have the keyboard. */
const scrolls: Record<string, (area: Element) => number> = {
  ArrowUp: () => -40,
  ArrowDown: () => 40,
  PageUp: ({ clientHeight }) => -clientHeight * 0.875,
  PageDown: ({ clientHeight }) => clientHeight * 0.875,
  Home: ({ scrollTop }) => -scrollTop,
};
let reading: AbortController | undefined;

/**
 * A click on the messages leaves the keyboard with the text box. The first key would be too late
 * for an accent: the system composes it only when a box has the keyboard before it. Until
 * something is written, the keys that scroll still scroll the messages. Selected text stays
 * selected, to be copied, and a video keeps its keys.
 */
export function clickedAround(
  box: RefObject<HTMLTextAreaElement | null>,
  target: EventTarget,
  toEnd: () => void,
): void {
  const area = document.querySelector('.conversation .area');
  // A click in the box of the text is for the text, whose arrows then move the caret.
  if (target instanceof Element && target.closest('.box'))
    return reading?.abort();
  if (
    !box.current ||
    !area ||
    !(target instanceof Element) ||
    target.closest('button, input, textarea, video, dialog') ||
    // Letting go of the button that opened a menu can be a click too.
    document.querySelector('.menu') ||
    getSelection()?.isCollapsed === false
  )
    return;
  box.current.focus({ preventScroll: true });
  reading?.abort();
  const now = (reading = new AbortController());
  const { signal } = now;
  const stop = () => now.abort();
  box.current.addEventListener(
    'keydown',
    (event) => {
      const { key, shiftKey, ctrlKey, metaKey, altKey } = event;
      const scroll = scrolls[key];
      if (shiftKey || ctrlKey || metaKey || altKey) return;
      if (!scroll && key !== 'End') return;
      event.preventDefault();
      if (scroll) area.scrollBy({ top: scroll(area) });
      // The newest messages may not be drawn yet.
      else toEnd();
    },
    { signal },
  );
  for (const event of ['input', 'compositionstart', 'pointerdown', 'blur'])
    box.current.addEventListener(event, stop, { signal });
}

/**
 * Gives the text box the keyboard before a key does its work, so what is typed with a message or
 * its button in focus enters the box, at its caret. Nothing is taken from another box, a menu, or
 * what is open over the conversation.
 */
export function typeInto(box: HTMLTextAreaElement, event: KeyboardEvent): void {
  // Not `composing`: with no text box in focus no input method takes the key, so it is never 229.
  if (event.defaultPrevented || event.isComposing || !writes(event)) return;
  if (document.querySelector('dialog[open], .menu')) return;
  const active = document.activeElement;
  const button = active instanceof HTMLButtonElement;
  if (button && event.key === ' ') return;
  if (
    !active ||
    active === document.body ||
    ((button || active.matches('.area, .quote, .author, .person, .link')) &&
      active.closest('.conversation')?.contains(box))
  )
    box.focus();
}

/** What had the keyboard is gone. */
export const giveBack = (conversation: HTMLElement): void =>
  conversation
    .querySelector<HTMLElement>('.composer textarea')
    ?.focus({ preventScroll: true });
/**
 * Something covers the conversation: no key may reach what nobody sees in it. A dialog of it
 * stays in sight.
 */
export function takeAway(conversation: HTMLElement): void {
  const active = document.activeElement;
  if (
    active instanceof HTMLElement &&
    conversation.contains(active) &&
    !active.closest('dialog')
  )
    active.blur();
}

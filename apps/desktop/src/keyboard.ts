import { composing } from './conversation/typing.ts';

/** Something is over the list and the conversation, and the keys are for it. */
export const covered = (): boolean =>
  document.querySelector('dialog[open], .menu') !== null;

/** Whether the keys write where they are. */
export const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable || /^(INPUT|TEXTAREA)$/.test(target.tagName));

/**
 * Whether a key goes from one thing to another. In a text it moves only the caret, and in a video
 * the time, but Up and Down leave a box of one line for the list below it.
 */
function navigates(event: KeyboardEvent): boolean {
  const { key, target, ctrlKey, metaKey, altKey } = event;
  if (composing(event) || ctrlKey || metaKey) return false;
  // With Option, a Mac goes through more things.
  if (key === 'Tab') return true;
  if (altKey || !(target instanceof Element)) return false;
  if (target.matches('textarea, video')) return false;
  if (key === 'ArrowUp' || key === 'ArrowDown') return true;
  return (
    /^(Arrow(Left|Right)|Page(Up|Down)|Home|End)$/.test(key) &&
    !target.matches('input:not([type=radio])')
  );
}

/**
 * Says to the style sheets whether the person goes through the window with the keyboard, until
 * the next click. `:focus-visible` cannot: a text box always matches it, and so can what the app
 * itself gave the keyboard.
 */
export function followKeyboard(): void {
  const { dataset } = document.documentElement;
  addEventListener(
    'keydown',
    (event) => {
      if (navigates(event)) dataset.keyboard = '';
    },
    { capture: true },
  );
  addEventListener('pointerdown', () => delete dataset.keyboard, {
    capture: true,
  });
}

import { useEffect, useState } from 'react';
import { composing, mac } from '../conversation/typing.ts';
import { covered } from '../keyboard.ts';
import type { Item } from './items.ts';

/** Held for less, as in Cmd+C, the numbers do not show. */
export const holdMs = 400;
const most = 9;
const modifier = mac ? 'Meta' : 'Control';
type Key = Pick<
  KeyboardEvent,
  'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'
>;

/** Whether the key of the numbers is down, and no other one with it. */
const held = ({ ctrlKey, metaKey, altKey, shiftKey }: Key): boolean =>
  (mac ? metaKey && !ctrlKey : ctrlKey && !metaKey) && !altKey && !shiftKey;

/** The first chats of the list, in its order, also those that are not in sight. */
export const firstChats = (items: readonly Item[]): readonly Item[] =>
  items.filter(({ type }) => type === 'chat').slice(0, most);

/**
 * The chat of a number. While the numbers show, each one stays with the chat that it was shown on,
 * whose place can change meanwhile: opening one can move the one that was open.
 */
export const chatAt = (
  items: readonly Item[],
  numbered: readonly string[] | null,
  index: number,
): Item | undefined =>
  numbered
    ? items.find(({ key }) => key === numbered[index])
    : firstChats(items)[index];

/** Tells when the key was held alone for a moment, and when it was let go. */
export function followHold(
  target: EventTarget,
  tell: (held: boolean) => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const end = () => {
    clearTimeout(timer);
    tell(false);
  };
  const onDown = (event: Event) => {
    const key = event as KeyboardEvent;
    if (key.key !== modifier) {
      clearTimeout(timer);
      if (!held(key)) tell(false);
    } else if (!key.repeat) {
      clearTimeout(timer);
      if (held(key)) timer = setTimeout(tell, holdMs, true);
    }
  };
  const onUp = (event: Event) => {
    const key = event as KeyboardEvent;
    // Some systems still say that a key is down as it goes up.
    if (key.key === modifier || !held(key)) end();
  };
  const listeners = [
    ['keydown', onDown],
    ['keyup', onUp],
    // Let go in another window, as after Cmd+Tab, it is not heard here. What is in the page also
    // says so as it loses the keyboard, as the list does to the chat that a number opens.
    ['blur', (event: Event) => event.target === target && end()],
    ['pointerdown', () => clearTimeout(timer)],
  ] as const;
  for (const [name, listener] of listeners)
    target.addEventListener(name, listener, { capture: true });
  return () => {
    clearTimeout(timer);
    for (const [name, listener] of listeners)
      target.removeEventListener(name, listener, { capture: true });
  };
}

/** Cmd+1 to Cmd+9, or with Ctrl elsewhere. Says whether to show the numbers. */
export function useNumbers(open: (index: number) => void): boolean {
  const [shown, setShown] = useState(false);
  useEffect(
    () => followHold(window, (held) => setShown(held && !covered())),
    [],
  );
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!/^[1-9]$/.test(event.key) || !held(event) || composing(event))
        return;
      event.preventDefault();
      if (!event.repeat && !covered()) open(Number(event.key) - 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  return shown;
}

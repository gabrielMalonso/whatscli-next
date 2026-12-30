import {
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import type { RefObject } from 'react';
import { partOf } from '../account.tsx';
import type { Part } from '../account.tsx';
import { covered } from '../keyboard.ts';
import type { AllChats } from '../list/all.ts';
import type { ListModel } from '../list/model.ts';
import { glances } from './all.ts';
import { isOpen } from '../list/opened.ts';
import { drawnOf, Looking } from './looking.ts';
import type { Peek } from './peek.ts';

/** With these the list itself moves or closes what the space bar opened. */
const ofList = /^( |Arrow(Up|Down)|Page(Up|Down)|Home|End)$/;
/** Pressed alone they do nothing yet. */
const modifiers = /^(Shift|Control|Alt|Meta|CapsLock|Fn)$/;

/**
 * Where the mouse is, also for a list that takes the place of another: it can come under a mouse
 * that only pressed something in a window over it.
 */
const mouse = { x: NaN, y: NaN };

/** What is drawn for a chat that is looked at has this mark, wherever it stands. */
const inPeeked = (target: EventTarget | null): boolean =>
  target instanceof Element && target.closest('[data-peeked]') !== null;

/** The chat of what is under the mouse. The buttons of its row have a use of their own. */
const keyAt = (rows: Element, target: EventTarget | null): string | null =>
  target instanceof Element && rows.contains(target) && !target.closest('.acts')
    ? (target.closest<HTMLElement>('.row')?.dataset.key ?? null)
    : null;

/** Follows the mouse, the keys and the scroll of the window. Returns how to stop. */
function follow(
  peek: Peek<unknown>,
  rows: HTMLElement,
  /** Where the app itself last took the list to. */
  scroll: () => number,
): () => void {
  const over = new AbortController();
  const stop = () => peek.stop();
  const on = <Name extends keyof WindowEventMap>(
    name: Name,
    hear: (event: WindowEventMap[Name]) => void,
  ) =>
    window.addEventListener(name, hear, {
      capture: true,
      signal: over.signal,
    });
  on('pointermove', (event) => {
    const { clientX: x, clientY: y, target } = event;
    // The web view also says that the mouse moved when the rows move under it, not always with the
    // very same place.
    if (
      event.pointerType !== 'mouse' ||
      Math.hypot(x - mouse.x, y - mouse.y) < 1
    )
      return;
    Object.assign(mouse, { x, y });
    if (inPeeked(target)) peek.hold();
    // Dragging. Of the other buttons, WebKitGTK does not always say that they were let go.
    else if (event.buttons & 1) peek.stop();
    else if (target instanceof Element && rows.contains(target))
      peek.over(keyAt(rows, target), { x, y });
    else peek.over(null, { x, y });
  });
  on('pointerout', (event) => {
    // Out of the window, where it moves no more.
    if (event.relatedTarget === null) peek.over(null, mouse);
  });
  on('pointerdown', ({ target, clientX: x, clientY: y }) => {
    Object.assign(mouse, { x, y });
    if (!inPeeked(target)) peek.press({ x, y });
  });
  on('scroll', ({ target }) => {
    // The app moves the list to hold what is on screen in its place, as chats come above it.
    if (target === rows && rows.scrollTop !== scroll()) peek.stop();
  });
  on('dragenter', stop);
  on('resize', stop);
  on('blur', ({ target }) => {
    if (target === window) peek.stop();
  });
  on('keydown', (event) => {
    if (modifiers.test(event.key)) return;
    const view = peek.snapshot();
    if (view && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
    } else if (
      (view?.by === 'keys' || peek.opening === 'keys') &&
      event.target === rows &&
      ofList.test(event.key)
    )
      return;
    peek.stop();
  });
  return () => over.abort();
}

/**
 * Looks at a chat of the list without opening it: with the mouse at rest on its row, or with the
 * space bar.
 */
export function usePeek(
  parts: readonly Part[],
  model: ListModel | AllChats,
  /** The rows. */
  box: RefObject<HTMLElement | null>,
) {
  const [looking] = useState(
    () =>
      new Looking(
        glances,
        (key, by) =>
          !covered() &&
          document.hasFocus() &&
          // In a narrow window the list is all that there is, and nothing goes over it.
          box.current!.getBoundingClientRect().right < innerWidth &&
          // The rows can have moved under the mouse, or something can be over them.
          (by === 'keys' ||
            keyAt(box.current!, document.elementFromPoint(mouse.x, mouse.y)) ===
              key),
      ),
  );
  const { peek } = looking;
  /** Not one that is open already. */
  const chatAt = (key: string) => {
    const item = model.items.find((one) => one.key === key);
    const part = item?.type === 'chat' && partOf(parts, item);
    if (!part) return null;
    const { opened } = model;
    return item.account === opened?.account && isOpen(item.chat, opened)
      ? null
      : { item, part };
  };
  const view = useSyncExternalStore(peek.subscribe, peek.snapshot);
  useLayoutEffect(() => looking.look(chatAt));
  useEffect(() => {
    // Until the hand moves, as after any press.
    if (!Number.isNaN(mouse.x)) peek.press({ ...mouse });
    const over = follow(peek, box.current!, () => model.scroll);
    return () => {
      over();
      peek.stop();
    };
  }, [peek, box, model]);
  useEffect(() => looking.hear(), [looking]);
  return { peek, peeked: drawnOf(view, chatAt) };
}

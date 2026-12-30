import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { leave } from '../motion.ts';
import { Tint, useTint } from '../tint.tsx';
import './menu.css';

export type MenuPlace = {
  x: number;
  y: number;
  /**
   * What must stay in sight: the box opens above it, or below when there is more room there, and
   * is no higher than that room. It begins at `left` or ends at `right`; without them, `x` is its
   * middle.
   */
  beside?: { left?: number; right?: number; top: number; bottom: number };
  /** The button that opened it, which also closes it. The right button of the mouse has none. */
  opener?: HTMLElement | undefined;
};

/**
 * For a button that opens one. React writes this once, and `Floating` says there when it is open:
 * so no button has to know.
 */
export const opens = (role: 'menu' | 'dialog') =>
  ({ 'aria-haspopup': role, 'aria-expanded': false }) as const;

/** Where a menu opens: below its button. */
export const below = (opener: HTMLElement): MenuPlace => {
  const { left, bottom } = opener.getBoundingClientRect();
  return { x: left, y: bottom, opener };
};

/** Where a box opens around its button, which stays in sight. `opener` is what closes it. */
export const around = (
  button: HTMLElement,
  opener: HTMLElement | undefined,
): MenuPlace => {
  const beside = button.getBoundingClientRect();
  const { left, top, width, height } = beside;
  return { x: left + width / 2, y: top + height / 2, beside, opener };
};

const step = 48;

/** The keys that scroll `list`, in a box where they choose nothing. */
export function scrollWith(
  event: KeyboardEvent<HTMLDivElement>,
  list: Element,
): void {
  const by = {
    ArrowDown: step,
    ArrowUp: -step,
    PageDown: list.clientHeight,
    PageUp: -list.clientHeight,
    End: list.scrollHeight,
    Home: -list.scrollHeight,
  }[event.key];
  if (by === undefined) return;
  event.preventDefault();
  list.scrollBy({ top: by });
}

/** Gives the box the place and, beside something, the greatest height that `at` asks for. */
function settle(
  element: HTMLElement,
  { x, y, beside, opener }: MenuPlace,
): void {
  const { style } = element;
  const { innerWidth, innerHeight } = window;
  // Its own size: it is drawn smaller while it grows.
  const width = element.offsetWidth;
  let gap = 0;
  let left = Math.max(0, Math.min(x, innerWidth - width));
  let top = Math.max(0, Math.min(y, innerHeight - element.offsetHeight));
  if (beside) {
    style.maxHeight = '';
    gap = parseFloat(getComputedStyle(element).marginTop);
    const above = beside.top - 2 * gap;
    const below = innerHeight - beside.bottom - 2 * gap;
    const up = above >= Math.min(below, element.offsetHeight);
    style.maxHeight = `${up ? above : below}px`;
    const end = beside.right ?? x + width / 2;
    left = Math.max(
      gap,
      Math.min(beside.left ?? end - width, innerWidth - width - gap),
    );
    top = up ? above - element.offsetHeight : beside.bottom;
  } else if (opener && top < y) {
    // Without room below its button it goes above, or else beside: never over what closes it.
    const button = opener.getBoundingClientRect();
    if (button.top >= element.offsetHeight) {
      y = button.top;
      top = y - element.offsetHeight;
    } else if (button.right + width <= innerWidth) left = button.right;
    else left = Math.max(0, button.left - width);
  }
  style.left = `${left}px`;
  style.top = `${top}px`;
  style.transformOrigin = `${x - left}px ${y - top - gap}px`;
}

/**
 * A small box over the window, near what was clicked. It has the keyboard while it is open.
 * Esc, a click elsewhere or on what opened it, or a scroll closes it with nothing done.
 */
export function Floating({
  role,
  label,
  at,
  onClose,
  onEscape,
  onKey,
  className = '',
  stays = false,
  hearsTab = false,
  children,
}: {
  role: 'menu' | 'dialog';
  label: string;
  at: MenuPlace;
  onClose: () => void;
  /** In place of `onClose`, for a box that Esc takes back to what it was. */
  onEscape?: (() => void) | undefined;
  onKey: (event: KeyboardEvent<HTMLDivElement>) => void;
  className?: string;
  /** Also when what is under it scrolls. */
  stays?: boolean;
  /** Tab goes through what is in it, which `onKey` does. Otherwise it closes it. */
  hearsTab?: boolean;
  children: ReactNode;
}) {
  const color = useTint();
  // What is outside of an open window takes no click, and is under it.
  const [over] = useState(
    () =>
      [...document.querySelectorAll('dialog:modal')].at(-1) ?? document.body,
  );
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current!;
    settle(element, at);
    const { activeElement } = document;
    // On a Mac, a click gives no button the keyboard.
    const before = activeElement === document.body ? at.opener : activeElement;
    (element.querySelector('input') ?? element).focus();
    return () => {
      // Unless what was chosen gave the keyboard to something else.
      if (
        element.contains(document.activeElement) &&
        before instanceof HTMLElement
      )
        before.focus({ preventScroll: true });
    };
  }, [at]);
  // What is in it can come later. It grows away from what must stay in sight, or changes sides.
  useLayoutEffect(() => {
    if (!at.beside) return;
    const element = box.current!;
    const sizes = new ResizeObserver(() => settle(element, at));
    sizes.observe(element);
    return () => sizes.disconnect();
  }, [at]);
  const { opener } = at;
  useLayoutEffect(() => {
    opener?.setAttribute('aria-expanded', 'true');
    // Unless it became another button, which opens nothing.
    return () => {
      if (opener?.ariaExpanded) opener.ariaExpanded = 'false';
    };
  }, [opener]);
  useLayoutEffect(() => {
    const element = box.current!;
    return () => leave(element, `menu-box ${className}`, undefined, over);
  }, [className, over]);
  useEffect(() => {
    const outside = (event: Event) => {
      const target = event.target as Element;
      // A toast is over it, and is not about it.
      if (box.current!.contains(target) || target.closest('.toasts')) return;
      // A box that was opened from this one comes after it, and is over it.
      const other = target.closest('.menu');
      if (
        other &&
        box.current!.compareDocumentPosition(other) &
          Node.DOCUMENT_POSITION_FOLLOWING
      )
        return;
      // That waits for its click, or the click would open it again.
      if (event.type === 'pointerdown' && opener?.contains(target)) return;
      onClose();
    };
    const again = (event: Event) => {
      if (!opener?.contains(event.target as Node)) return;
      // The button does not hear of it, nor does it take the keyboard.
      event.preventDefault();
      event.stopPropagation();
      if (event.type === 'click') onClose();
    };
    const events = [
      'pointerdown',
      'contextmenu',
      // A scroll moves what the box is about away from it.
      ...(stays ? [] : ['wheel' as const]),
    ] as const;
    for (const name of events)
      window.addEventListener(name, outside, { capture: true });
    window.addEventListener('mousedown', again, { capture: true });
    window.addEventListener('click', again, { capture: true });
    window.addEventListener('blur', onClose);
    window.addEventListener('resize', onClose);
    return () => {
      for (const name of events)
        window.removeEventListener(name, outside, { capture: true });
      window.removeEventListener('mousedown', again, { capture: true });
      window.removeEventListener('click', again, { capture: true });
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose, opener, stays]);
  return createPortal(
    <Tint color={color}>
      <div
        ref={box}
        // Whoever asks whether a menu is open looks for `menu`, which one that leaves does not have.
        className={`menu menu-box ${className}`}
        role={role}
        aria-label={label}
        tabIndex={-1}
        onKeyDown={(event) => {
          // Every key is the box's while it is open, so none reaches the list or a text box.
          event.stopPropagation();
          if (event.ctrlKey || event.metaKey || event.altKey) return;
          // With nothing chosen yet, the key that opened it closes it, but not while it is held.
          const again =
            /^(Enter| )$/.test(event.key) &&
            !!opener &&
            !event.repeat &&
            event.target === event.currentTarget;
          if (event.key === 'Escape' && onEscape) {
            event.preventDefault();
            // The button that has the keyboard can go.
            event.currentTarget.focus();
            onEscape();
          } else if (
            event.key === 'Escape' ||
            (event.key === 'Tab' && !hearsTab) ||
            again
          ) {
            event.preventDefault();
            onClose();
          } else onKey(event);
        }}
        // It can be drawn from inside a message, which has clicks and a menu of its own.
        onClick={(event) => event.stopPropagation()}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        {children}
      </div>
    </Tint>,
    over,
  );
}

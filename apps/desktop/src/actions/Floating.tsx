import { useEffect, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent, ReactNode, RefObject } from 'react';
import { createPortal } from 'react-dom';
import { leave } from '../motion.ts';
import { Tint, useTint } from '../tint.tsx';
import './menu.css';

export type MenuPlace = {
  x: number;
  y: number;
  /**
   * What must stay in sight: the box opens above it, or below when there is more room there, and
   * is no higher than that room. Without `left`, `x` is its middle.
   */
  beside?: { left?: number; top: number; bottom: number };
};

/** Gives the box the place and, beside something, the greatest height that `at` asks for. */
function settle(element: HTMLElement, { x, y, beside }: MenuPlace): void {
  const { style } = element;
  const { innerWidth, innerHeight } = window;
  // Its own size: it is drawn smaller while it grows.
  const width = element.offsetWidth;
  let gap = 0;
  let left = Math.max(0, Math.min(x, innerWidth - width));
  let top = Math.max(0, Math.min(y, innerHeight - element.offsetHeight));
  if (beside) {
    gap = parseFloat(getComputedStyle(element).marginTop);
    const above = beside.top - 2 * gap;
    const below = innerHeight - beside.bottom - 2 * gap;
    const up = above >= Math.min(below, element.offsetHeight);
    style.maxHeight = `${up ? above : below}px`;
    left = Math.max(
      gap,
      Math.min(beside.left ?? x - width / 2, innerWidth - width - gap),
    );
    top = up ? above - element.offsetHeight : beside.bottom;
  }
  style.left = `${left}px`;
  style.top = `${top}px`;
  style.transformOrigin = `${x - left}px ${y - top - gap}px`;
}

/**
 * A small box over the window, near what was clicked. It has the keyboard while it is open.
 * Esc, a click elsewhere or a scroll closes it with nothing done.
 */
export function Floating({
  role,
  label,
  at,
  onClose,
  onKey,
  className = '',
  opener,
  children,
}: {
  role: 'menu' | 'dialog';
  label: string;
  at: MenuPlace;
  onClose: () => void;
  onKey: (event: KeyboardEvent<HTMLDivElement>) => void;
  className?: string;
  /** What opens and closes it. It then goes on over what scrolls. */
  opener?: RefObject<HTMLElement | null>;
  children: ReactNode;
}) {
  const color = useTint();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current!;
    settle(element, at);
    const before = document.activeElement;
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
  useLayoutEffect(() => {
    const element = box.current!;
    return () => leave(element, `menu-box ${className}`);
  }, [className]);
  useEffect(() => {
    const outside = (event: Event) => {
      const target = event.target as Node;
      if (![box, opener].some((part) => part?.current?.contains(target)))
        onClose();
    };
    const events = [
      'pointerdown',
      'contextmenu',
      // A scroll moves what the box is about away from it.
      ...(opener ? [] : ['wheel' as const]),
    ] as const;
    for (const name of events)
      window.addEventListener(name, outside, { capture: true });
    window.addEventListener('blur', onClose);
    window.addEventListener('resize', onClose);
    return () => {
      for (const name of events)
        window.removeEventListener(name, outside, { capture: true });
      window.removeEventListener('blur', onClose);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose, opener]);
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
          if (event.key === 'Escape' || event.key === 'Tab') {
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
    document.body,
  );
}

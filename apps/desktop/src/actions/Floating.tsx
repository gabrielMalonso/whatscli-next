import { useEffect, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Tint, useTint } from '../tint.tsx';
import './menu.css';

export type MenuPlace = { x: number; y: number };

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
  children,
}: {
  role: 'menu' | 'dialog';
  label: string;
  at: MenuPlace;
  onClose: () => void;
  onKey: (event: KeyboardEvent<HTMLDivElement>) => void;
  children: ReactNode;
}) {
  const color = useTint();
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current!;
    const { width, height } = element.getBoundingClientRect();
    const { innerWidth, innerHeight } = window;
    element.style.left = `${Math.max(0, Math.min(at.x, innerWidth - width))}px`;
    element.style.top = `${Math.max(0, Math.min(at.y, innerHeight - height))}px`;
    const before = document.activeElement;
    element.focus();
    return () => {
      // Unless what was chosen gave the keyboard to something else.
      if (
        element.contains(document.activeElement) &&
        before instanceof HTMLElement
      )
        before.focus({ preventScroll: true });
    };
  }, [at]);
  useEffect(() => {
    const outside = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) onClose();
    };
    // A scroll moves what the box is about away from it.
    const events = ['pointerdown', 'wheel', 'contextmenu'] as const;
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
  }, [onClose]);
  return createPortal(
    <Tint color={color}>
      <div
        ref={box}
        className="menu"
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

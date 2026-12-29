import { useEffect, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import './menu.css';

export type MenuItem = { label: string; run: () => void } &
  /** `apart` puts a line above it. */
  (
    | { icon: IconName; apart?: true }
    /** In a row above the others. `mine` is the account's reaction now. */
    | { emoji: string; mine: boolean }
  );
export type MenuPlace = { x: number; y: number };

/**
 * The menu of a chat or message. It keeps what was on screen when it opened, and runs at most
 * one item. Anything else closes it with nothing done.
 */
export function Menu({
  label,
  items,
  at,
  onClose,
}: {
  label: string;
  items: readonly MenuItem[];
  at: MenuPlace;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const done = useRef(false);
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
    // A scroll moves what the menu is about away from it.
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

  const emoji = items.filter((item) => 'emoji' in item);
  const lines = items.filter((item) => 'icon' in item);
  const onKeyDown = (event: KeyboardEvent) => {
    // Every key is the menu's while it is open, so none reaches the list or a text box.
    event.stopPropagation();
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault();
      return onClose();
    }
    const buttons = [
      ...box.current!.querySelectorAll<HTMLButtonElement>('button'),
    ];
    const now = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const row = emoji.length;
    const last = buttons.length - 1;
    const down = now < 0 ? 0 : now < row ? row : now + 1;
    const up = now < 0 ? last : now === row && row ? 0 : now - 1;
    const to: Record<string, number> = {
      ArrowDown: down > last ? 0 : down,
      ArrowUp: up < 0 || (now >= 0 && now < row) ? last : up,
      ArrowRight: now < row ? Math.min(now + 1, row - 1) : now,
      ArrowLeft: now < row ? Math.max(now - 1, 0) : now,
      Home: 0,
      End: last,
    };
    const next = to[event.key];
    if (next === undefined) return;
    event.preventDefault();
    buttons[next]?.focus();
  };
  const button = (item: MenuItem) => (
    <button
      key={item.label}
      type="button"
      className={'apart' in item ? 'apart' : undefined}
      role={'emoji' in item ? 'menuitemradio' : 'menuitem'}
      aria-checked={'emoji' in item ? item.mine : undefined}
      aria-label={item.label}
      title={'emoji' in item ? item.label : undefined}
      tabIndex={-1}
      onKeyDown={(event) => {
        // Holding the key that opened the menu, or that chose, is one press.
        if (event.repeat && (event.key === 'Enter' || event.key === ' '))
          event.preventDefault();
      }}
      onClick={() => {
        if (done.current) return;
        done.current = true;
        onClose();
        item.run();
      }}
    >
      {'emoji' in item ? (
        item.emoji
      ) : (
        <>
          <Icon name={item.icon} /> {item.label}
        </>
      )}
    </button>
  );
  return createPortal(
    <div
      ref={box}
      className="menu"
      role="menu"
      aria-label={label}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onContextMenu={(event) => event.preventDefault()}
    >
      {emoji.length > 0 && (
        <div className="emoji" role="group" aria-label="Reagir">
          {emoji.map(button)}
        </div>
      )}
      {lines.map(button)}
    </div>,
    document.body,
  );
}

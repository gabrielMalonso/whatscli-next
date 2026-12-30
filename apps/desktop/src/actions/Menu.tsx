import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import { Drawing } from '../emoji/Drawing.tsx';
import { Own } from '../emoji/Own.tsx';
import { around, Floating } from './Floating.tsx';
import type { MenuPlace } from './Floating.tsx';

type Item = { label: string } & (
  | ({ run: () => void } &
      /** `apart` puts a line above it. */
      (
        | {
            icon: IconName;
            apart?: true;
            /** At its end, such as an hour. */
            detail?: string | undefined;
            /** For one choice among several: whether it is the one now. */
            checked?: boolean;
            /** What it is while Option (Alt on Linux) is held, as in the menus of a Mac. */
            held?: { label: string; run: () => void };
          }
        /** In a row above the others. `mine` is the account's reaction now. */
        | EmojiItem
      ))
  /** After the emoji: opens the others, beside itself. */
  | { more: (at: MenuPlace) => void }
);
type EmojiItem = { emoji: string; mine: boolean };
export type MenuItem =
  | Item
  /** Below those: the emoji that the person chose for all menus, and what each one does here. */
  | { label: string; own: (emoji: string) => Item };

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
  const done = useRef(false);

  /** Whether the emoji of the person are being changed: nothing else answers meanwhile. */
  const [editing, setEditing] = useState(false);

  const [holding, setHolding] = useState(false);
  useEffect(() => {
    // As it goes up, WebKitGTK still says that it is held.
    const look = ({ key, type, altKey }: globalThis.KeyboardEvent) =>
      setHolding(key === 'Alt' ? type === 'keydown' : altKey);
    window.addEventListener('keydown', look, true);
    window.addEventListener('keyup', look, true);
    return () => {
      window.removeEventListener('keydown', look, true);
      window.removeEventListener('keyup', look, true);
    };
  }, []);

  const emoji = items.filter((item) => 'emoji' in item || 'more' in item);
  const own = items.find((item) => 'own' in item);
  const lines = items.filter((item) => 'icon' in item);
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    // Holding the key that opened the menu, or that chose, is one press.
    if (event.repeat && (event.key === 'Enter' || event.key === ' '))
      event.preventDefault();
    const rows: HTMLButtonElement[][] = [];
    let before: Element | null = null;
    for (const button of event.currentTarget.querySelectorAll('button')) {
      if (button.closest('[inert]')) continue;
      const group = button.closest('[role=group]');
      if (group && group === before) rows.at(-1)!.push(button);
      else rows.push([button]);
      before = group;
    }
    const now = document.activeElement as HTMLButtonElement;
    const at = rows.findIndex((row) => row.includes(now));
    const row = rows[at] ?? [];
    const place = row.indexOf(now);
    /** The one below or above, and the last of a row from the last of another. */
    const beside = (by: number) => {
      const next = rows.at((at + by) % rows.length)!;
      return row.length > 1 && place === row.length - 1
        ? next.at(-1)
        : next[Math.min(Math.max(place, 0), next.length - 1)];
    };
    const to: Record<string, HTMLButtonElement | undefined> = {
      ArrowDown: beside(1),
      ArrowUp: at < 0 ? rows.at(-1)!.at(-1) : beside(-1),
      ArrowRight: row[place + 1] ?? now,
      ArrowLeft: row[place - 1] ?? now,
      Home: rows[0]![0],
      End: rows.at(-1)!.at(-1),
    };
    const next = to[event.key];
    if (!next) return;
    event.preventDefault();
    next.focus();
  };
  const button = (named: Item) => {
    const held = holding && 'held' in named && named.held;
    const item = held ? { ...named, ...held } : named;
    const checked =
      'emoji' in item ? item.mine : 'icon' in item ? item.checked : undefined;
    return (
      <button
        // The same one, so the keyboard stays on it.
        key={named.label}
        type="button"
        className={'apart' in item ? 'apart' : undefined}
        role={checked === undefined ? 'menuitem' : 'menuitemradio'}
        aria-checked={checked}
        aria-label={
          'icon' in item && item.detail
            ? `${item.label}, ${item.detail}`
            : item.label
        }
        aria-haspopup={'more' in item ? 'dialog' : undefined}
        title={'icon' in item ? undefined : item.label}
        tabIndex={-1}
        onClick={({ currentTarget }) => {
          if (done.current) return;
          done.current = true;
          const place = around(currentTarget, at.opener);
          onClose();
          if ('run' in item) item.run();
          else item.more(place);
        }}
      >
        {'emoji' in item ? (
          <Drawing text={item.emoji} />
        ) : 'more' in item ? (
          <Icon name="plus" />
        ) : (
          <>
            <Icon name={item.icon} /> {item.label}
            {item.detail && <small>{item.detail}</small>}
          </>
        )}
      </button>
    );
  };
  return (
    <Floating
      role="menu"
      label={label}
      at={at}
      onClose={onClose}
      onEscape={editing ? () => setEditing(false) : undefined}
      onKey={onKey}
    >
      {emoji.length > 0 && (
        <div className="emoji">
          <div role="group" aria-label="Reagir" inert={editing}>
            {emoji.map(button)}
          </div>
          {own && (
            <Own
              label={own.label}
              draw={(emoji) => button(own.own(emoji))}
              editing={editing}
              onEditing={setEditing}
            />
          )}
        </div>
      )}
      <div inert={editing}>{lines.map(button)}</div>
    </Floating>
  );
}

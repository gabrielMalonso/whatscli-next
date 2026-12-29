import { useRef } from 'react';
import type { KeyboardEvent } from 'react';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import { Drawing } from '../emoji/Drawing.tsx';
import { Floating } from './Floating.tsx';
import type { MenuPlace } from './Floating.tsx';

export type MenuItem = { label: string } & (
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
          }
        /** In a row above the others. `mine` is the account's reaction now. */
        | { emoji: string; mine: boolean }
      ))
  /** After the emoji: opens the others, beside itself. */
  | { more: (at: MenuPlace) => void }
);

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

  const emoji = items.filter((item) => !('icon' in item));
  const lines = items.filter((item) => 'icon' in item);
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>('button'),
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
  const button = (item: MenuItem) => {
    const checked =
      'emoji' in item ? item.mine : 'icon' in item ? item.checked : undefined;
    return (
      <button
        key={item.label}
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
        onKeyDown={(event) => {
          // Holding the key that opened the menu, or that chose, is one press.
          if (event.repeat && (event.key === 'Enter' || event.key === ' '))
            event.preventDefault();
        }}
        onClick={({ currentTarget }) => {
          if (done.current) return;
          done.current = true;
          const place = currentTarget.getBoundingClientRect();
          onClose();
          if ('run' in item) return item.run();
          item.more({
            x: place.left + place.width / 2,
            y: place.top + place.height / 2,
            beside: place,
            opener: at.opener,
          });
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
    <Floating role="menu" label={label} at={at} onClose={onClose} onKey={onKey}>
      {emoji.length > 0 && (
        <div className="emoji" role="group" aria-label="Reagir">
          {emoji.map(button)}
        </div>
      )}
      {lines.map(button)}
    </Floating>
  );
}

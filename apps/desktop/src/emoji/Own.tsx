import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { around, opens } from '../actions/Floating.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { Icon } from '../list/icons.tsx';
import { Drawing } from './Drawing.tsx';
import { EmojiPanel } from './EmojiPanel.tsx';
import { mostOwn, useOwn, withOwn } from './used.ts';

/**
 * The reactions that the person chose, the same in every menu. The pencil at the end changes
 * them in place, and then nothing here reacts. In the settings they can only be changed.
 */
export function Own({
  label,
  draw,
  editing = true,
  onEditing,
}: {
  label: string;
  /** The button that reacts with one. */
  draw?: (emoji: string) => ReactNode;
  editing?: boolean;
  /** Without it, it is not in a menu. */
  onEditing?: (editing: boolean) => void;
}) {
  const { own, keep } = useOwn();
  const row = useRef<HTMLDivElement>(null);
  /** The place whose emoji is being chosen. */
  const [choosing, setChoosing] = useState<{
    index: number;
    at: MenuPlace;
  } | null>(null);
  const onClose = useCallback(() => setChoosing(null), []);
  /** The place that changed last, until the keyboard is there. */
  const changed = useRef<number | null>(null);
  useLayoutEffect(() => {
    const index = changed.current;
    changed.current = null;
    // Only when the button that had the keyboard is gone.
    if (index === null || document.activeElement !== document.body) return;
    const places =
      row.current!.querySelectorAll<HTMLElement>('[aria-haspopup]');
    places[index]?.focus();
  });
  const change = (index: number, wanted: readonly string[]) => {
    changed.current = index;
    keep(wanted);
  };
  const button = (name: string) => ({
    type: 'button' as const,
    'aria-label': name,
    title: name,
    ...(onEditing && { role: 'menuitem', tabIndex: -1 }),
  });
  /** One that opens the panel, for its place. */
  const chooser = (index: number, name: string) => ({
    ...button(name),
    ...opens('dialog'),
    onClick: ({ currentTarget }: MouseEvent<HTMLElement>) =>
      setChoosing({ index, at: around(currentTarget, currentTarget) }),
  });
  const end = editing ? 'Pronto' : 'Editar emojis';
  return (
    <div ref={row} role="group" aria-label={label}>
      {own.map((emoji, index) =>
        editing ? (
          <span key={emoji} className="swap">
            <button {...chooser(index, `Trocar ${emoji}`)}>
              <Drawing text={emoji} />
            </button>
            <button
              {...button(`Remover ${emoji}`)}
              className="remove"
              onClick={() =>
                change(
                  index,
                  own.filter((one) => one !== emoji),
                )
              }
            >
              <Icon name="close" />
            </button>
          </span>
        ) : (
          draw?.(emoji)
        ),
      )}
      {editing && own.length < mostOwn && (
        <button
          {...chooser(own.length, 'Adicionar emoji')}
          className="only-icon slot"
        >
          <Icon name="plus" />
        </button>
      )}
      {onEditing && (
        <button
          {...button(end)}
          className="only-icon edit"
          onClick={() => onEditing(!editing)}
        >
          <Icon name={editing ? 'sent' : 'pencil'} />
        </button>
      )}
      {choosing && (
        <EmojiPanel
          kind="emojiReacted"
          uses={false}
          at={choosing.at}
          onClose={onClose}
          onPick={(emoji) => {
            const { index } = choosing;
            onClose();
            change(index, withOwn(own, index, emoji));
          }}
        />
      )}
    </div>
  );
}

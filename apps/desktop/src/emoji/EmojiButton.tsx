import { useCallback, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { MenuPlace } from '../actions/Floating.tsx';
import { Icon } from '../list/icons.tsx';
import { EmojiPanel } from './EmojiPanel.tsx';
import { write } from './write.ts';

/** The face beside the paper clip: opens the emoji, which go where the caret is, one after another. */
export function EmojiButton({
  box,
  onOpen,
}: {
  box: RefObject<HTMLTextAreaElement | null>;
  onOpen: () => void;
}) {
  const [at, setAt] = useState<MenuPlace | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const onClose = useCallback(() => {
    setAt(null);
    const text = box;
    text.current?.focus({ preventScroll: true });
  }, [box]);
  return (
    <>
      <button
        ref={button}
        type="button"
        className="add face"
        aria-label="Emojis"
        title="Emojis"
        aria-haspopup="dialog"
        aria-expanded={!!at}
        // The text keeps the keyboard, and its caret.
        onMouseDown={(event) => event.preventDefault()}
        onClick={({ currentTarget }) => {
          if (at) return onClose();
          onOpen();
          const { left, top, width, height } =
            currentTarget.getBoundingClientRect();
          const all = currentTarget.closest('.box')!.getBoundingClientRect();
          setAt({
            x: left + width / 2,
            y: top + height / 2,
            beside: { left: all.left, top: all.top, bottom: all.bottom },
          });
        }}
      >
        <Icon name="smile" />
      </button>
      {at && (
        <EmojiPanel
          kind="emojiUsed"
          at={at}
          opener={button}
          onPick={(emoji) => write(box.current!, emoji)}
          onClose={onClose}
        />
      )}
    </>
  );
}

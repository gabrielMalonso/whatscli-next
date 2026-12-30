import { useCallback, useState } from 'react';
import type { RefObject } from 'react';
import { opens } from '../actions/Floating.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { Icon } from '../list/icons.tsx';
import type { SentSticker } from '../sending/attached.ts';
import type { Favoring } from './favoring.ts';
import { blobOf } from './files.ts';
import { dropSecondClick, fly } from './leaving.ts';
import { StickerPanel } from './StickerPanel.tsx';

/** Sends one, and returns the key of its message in the chat, or null when it did not leave. */
export type OnSticker = (sticker: SentSticker) => string | null;

/** Beside the microphone: as an audio, a sticker is a whole message, and the text stays. */
export function StickerButton({
  account,
  box,
  onSticker,
  favoring,
}: {
  account: string;
  box: RefObject<HTMLTextAreaElement | null>;
  /** Null until the chat is read, because nobody knows yet whom it would go to. */
  onSticker: OnSticker | null;
  favoring: Favoring;
}) {
  const [at, setAt] = useState<MenuPlace | null>(null);
  const onClose = useCallback(() => {
    setAt(null);
    const text = box;
    text.current?.focus({ preventScroll: true });
  }, [box]);
  return (
    <>
      <button
        type="button"
        className="add only-icon"
        aria-label="Figurinhas"
        title="Figurinhas"
        disabled={!onSticker}
        {...opens('dialog')}
        // The text keeps the keyboard, and its caret.
        onMouseDown={(event) => event.preventDefault()}
        onClick={({ currentTarget }) => {
          const { left, top, width, height } =
            currentTarget.getBoundingClientRect();
          const all = currentTarget.closest('.box')!.getBoundingClientRect();
          setAt({
            x: left + width / 2,
            y: top + height / 2,
            beside: { right: all.right, top: all.top, bottom: all.bottom },
            opener: currentTarget,
          });
        }}
      >
        <Icon name="sticker" />
      </button>
      {at && onSticker && (
        <StickerPanel
          account={account}
          at={at}
          favoring={favoring}
          onSend={({ sha256, sound }, url, picture) => {
            const blob = blobOf(url);
            const from = picture.getBoundingClientRect();
            const key = blob && onSticker({ sha256, blob, sound });
            dropSecondClick();
            onClose();
            if (key) fly(key, from);
          }}
          onClose={onClose}
        />
      )}
    </>
  );
}

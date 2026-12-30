import { useLayoutEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Icon } from './list/icons.tsx';
import { leave } from './motion.ts';
import { isBar } from './titlebar.ts';

/**
 * A window over the list and the conversation, which wait behind it as they were, for what would
 * be a page. It opens before the effects of whoever draws it, and goes when React takes it away.
 */
export function LargeWindow({
  label,
  playing,
  onClose,
  children,
}: {
  label: string;
  /** The audio that plays on, at the foot: nothing behind the window can be reached. */
  playing: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => leave(element, element.className, () => true);
  }, []);
  return (
    <dialog
      ref={dialog}
      className="large"
      aria-label={label}
      // Esc.
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      // Around it, where only what is behind the window is.
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (isBar(event.nativeEvent)) return;
        event.preventDefault();
        // What is being written is kept as the person leaves it.
        (document.activeElement as HTMLElement | null)?.blur();
        onClose();
      }}
    >
      {children}
      {playing}
      <button
        type="button"
        className="shut only-icon"
        aria-label="Fechar"
        onClick={onClose}
      >
        <Icon name="close" />
      </button>
    </dialog>
  );
}

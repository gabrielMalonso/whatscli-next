import { useLayoutEffect, useRef } from 'react';
import type { ComponentProps, ReactNode } from 'react';
import type { Color } from '../bridge.ts';
import { Icon } from '../list/icons.tsx';
import { leave, leaveOpen } from '../motion.ts';
import { tinted } from '../tint.tsx';
import { isBar } from '../titlebar.ts';
import './modal.css';

/** Closes the window that something is in. It is gone at once, and only a picture of it fades. */
export function shut(within: Element): void {
  const dialog = within.closest('dialog')!;
  leaveOpen(dialog);
  dialog.close();
}

/**
 * A window over the app, which waits behind it, out of focus. It is open for as long as it is
 * drawn, before the effects of whoever draws it: that one says what has the keyboard first.
 */
export function Modal({
  name,
  size,
  className = '',
  beside,
  color,
  stays = false,
  onLeave = shut,
  onClose,
  children,
  ...rest
}: Omit<ComponentProps<'dialog'>, 'ref' | 'style' | 'color'> & {
  /** What it is called: the title of a `medium` one, and in every one for a screen reader. */
  name: string;
  /**
   * `small` asks one thing and has buttons of its own; `medium` has a title beside its X; `large`
   * is for what would be a page, with the X in its corner. Without one, `className` has it all.
   */
  size?: 'small' | 'medium' | 'large';
  /** After the title of a `medium` one. */
  beside?: ReactNode;
  /** Of an account, where the window is outside of what has its color. */
  color?: Color | undefined;
  /** A click around it does not close it: something in it would be lost. */
  stays?: boolean;
  /** Its X, Esc and a click around it, when that does not just close it. */
  onLeave?: (dialog: Element) => void;
  /** It closed: whoever draws it takes it away. */
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    // Taken away while it is open, as by a click on what leads elsewhere.
    return () => {
      if (element.open) leave(element, element.className, () => true);
    };
  }, []);
  const classes = `modal ${size ?? ''} ${className}`;
  const x = (
    <button
      type="button"
      className="shut only-icon"
      aria-label="Fechar"
      onClick={() => onLeave(dialog.current!)}
    >
      <Icon name="close" />
    </button>
  );
  return (
    <dialog
      aria-label={name}
      {...rest}
      {...(color ? tinted(color, classes) : { className: classes })}
      ref={dialog}
      // Esc.
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onLeave(event.currentTarget);
      }}
      // React also says it of a question that is over this one, and was drawn in it.
      onClose={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      // Around it, where only what is behind the window is.
      onMouseDown={(event) => {
        if (stays || event.target !== event.currentTarget) return;
        if (isBar(event.nativeEvent)) return;
        // Or the click takes the keyboard from what it goes back to.
        event.preventDefault();
        // What is being written is kept as the person leaves it.
        (document.activeElement as HTMLElement | null)?.blur();
        onLeave(event.currentTarget);
      }}
    >
      {size === 'medium' && (
        <header>
          {x}
          <h2>{name}</h2>
          {beside}
        </header>
      )}
      {children}
      {size === 'large' && x}
    </dialog>
  );
}

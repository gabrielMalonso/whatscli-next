import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { IconButton } from '../list/IconButton.tsx';
import { closeOver } from '../media/scene.tsx';
import { Modal } from '../modal/Modal.tsx';
import { goBack, growFrom } from './grow.ts';
import { rest } from './rest.ts';
import './viewer.css';
import './grow.css';

/** What a click on is not one beside what is open, which closes it. */
const taken =
  'img, video, .blank, .pages, .leaves, .photo, .frame, .naming, .end, .arriving, .trouble, figcaption, button, .reading:has(.leaf), .bar, .others';

/** Around a photo, a video or a file: what it is, what can be done with it, and nothing else. */
export function Frame({
  name,
  title,
  save,
  small,
  className = '',
  rests = false,
  onGo,
  onClose,
  children,
}: {
  /** What a screen reader calls it. */
  name: string;
  title: ReactNode;
  save?: ReactNode;
  /** The small photo or the card that what is open came from, and goes back to. */
  small: () => HTMLElement | null;
  className?: string;
  /** What is around it goes while the mouse rests. */
  rests?: boolean;
  /** Goes to its message. */
  onGo?: () => void;
  onClose: () => void;
  children: ReactNode;
}) {
  const close = useRef<HTMLButtonElement>(null);
  const first = useRef(small);
  /** Whether the press was on something. Let go beside it, as the line of a video, it closes nothing. */
  const pressed = useRef(false);
  /** Until a first click here: of two in a row, the one before can be what opened this. */
  const opening = useRef(true);
  useEffect(() => {
    // Not on what leaves for the conversation, which comes first.
    close.current!.focus();
    growFrom(close.current!.closest('dialog')!, first.current());
  }, []);
  useEffect(
    () => (rests ? rest(close.current!.closest('dialog')!) : undefined),
    [rests],
  );
  const leave = (dialog: HTMLElement) => goBack(dialog, small());
  return (
    <Modal
      name={name}
      className={`viewer ${className}`}
      // It takes all of the app, so what is beside it is in it: the click below.
      stays
      onLeave={(dialog) => {
        leave(dialog as HTMLElement);
        (dialog as HTMLDialogElement).close();
      }}
      onClose={onClose}
      onPointerDown={({ target }) => {
        pressed.current = (target as Element).closest(taken) !== null;
      }}
      onClickCapture={(event) => {
        opening.current &&= event.detail > 1;
        // A photo counts its clicks by itself: see `enlarge.ts`.
        if (opening.current && !(event.target as Element).matches('figure img'))
          event.stopPropagation();
      }}
      onClick={(event) => {
        if (pressed.current || (event.target as Element).closest(taken)) return;
        leave(event.currentTarget);
        closeOver(event);
      }}
    >
      <header>
        <div className="naming">{title}</div>
        <div className="buttons">
          {onGo && (
            <IconButton
              name="Ver na conversa"
              icon="chat"
              onClick={(event) => {
                // The conversation moves to the message, so there is nowhere to go back to.
                goBack(event.currentTarget.closest('dialog')!, null);
                closeOver(event);
                onGo();
              }}
            />
          )}
          {save}
          <IconButton
            ref={close}
            name="Fechar"
            icon="close"
            className="shuts only-icon"
            onClick={(event) => {
              leave(event.currentTarget.closest('dialog')!);
              closeOver(event);
            }}
          />
        </div>
      </header>
      {children}
    </Modal>
  );
}

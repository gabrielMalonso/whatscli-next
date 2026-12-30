import { useEffect, useId, useRef } from 'react';
import type { ReactNode } from 'react';
import type { Color } from '../bridge.ts';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import { leaveOpen } from '../motion.ts';
import { tinted } from '../tint.tsx';
import './asking.css';

/** Closes the window that a button is in. It is gone at once, and only a picture of it fades. */
export function shut(within: Element): void {
  const dialog = within.closest('dialog')!;
  leaveOpen(dialog, 'asking');
  dialog.close();
}

/**
 * A window that asks one thing before it is done: a short title, what it is about, and the
 * answers, from "Cancelar" at the left to what it was opened for at the right.
 */
export function Asking({
  title,
  said,
  cancel: refusal = 'Cancelar',
  answers,
  careful = false,
  busy = false,
  color,
  onAnswer,
  onClose,
  children,
}: {
  title: string;
  said?: string;
  /** What the button that only closes it says. */
  cancel?: string;
  /** The buttons after that one: `main` is what Enter does, `bad` what nothing brings back. */
  answers?: ReactNode;
  /** Enter does nothing by itself: "Cancelar" has the keyboard as it opens. */
  careful?: boolean;
  /** It is on its way, and nothing takes it back: the window stays. */
  busy?: boolean;
  /** Of an account, where the window is outside of what has its color. */
  color?: Color;
  /** Of the submit button, and of Enter with it. */
  onAnswer?: (close: () => void) => void;
  onClose: () => void;
  children?: ReactNode;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    dialog.current!.showModal();
    const chosen = dialog.current!.querySelector<HTMLElement>(
      'input[type="radio"]:checked',
    );
    (careful ? cancel.current : chosen)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Only as it opens.
  }, []);
  return (
    <dialog
      ref={dialog}
      {...(color ? tinted(color, 'asking') : { className: 'asking' })}
      aria-labelledby={`${id}title`}
      aria-describedby={said && `${id}said`}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) shut(event.currentTarget);
      }}
      onClose={onClose}
      onKeyDown={(event) => {
        // The keys of what is around it are not for this window.
        event.stopPropagation();
        // The Enter that opened it, still held, does not answer it.
        if (event.key === 'Enter' && event.repeat) event.preventDefault();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const form = event.currentTarget;
          onAnswer?.(() => shut(form));
        }}
      >
        <h2 id={`${id}title`}>{title}</h2>
        {said && <p id={`${id}said`}>{said}</p>}
        {children}
        <footer>
          <button
            ref={cancel}
            type="button"
            disabled={busy}
            onClick={(event) => shut(event.currentTarget)}
          >
            {refusal}
          </button>
          {answers}
        </footer>
      </form>
    </dialog>
  );
}

/** The message that it is about, in one line. */
export function Which({ icon, line }: { icon?: IconName; line: string }) {
  return (
    <div className="which">
      {icon && <Icon name={icon} />}
      <bdi>{line}</bdi>
    </div>
  );
}

/** For how long: three times, side by side. */
export function Times<Time extends string>({
  options,
  chosen,
  onChoose,
}: {
  options: readonly [Time, string][];
  chosen: Time;
  onChoose: (time: Time) => void;
}) {
  return (
    <div className="times" role="radiogroup" aria-label="Por quanto tempo">
      {options.map(([time, called]) => (
        <label key={time}>
          <input
            type="radio"
            name="time"
            checked={time === chosen}
            onChange={() => onChoose(time)}
          />
          {called}
        </label>
      ))}
    </div>
  );
}

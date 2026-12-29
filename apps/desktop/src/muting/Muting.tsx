import { useEffect, useRef, useState } from 'react';
import type { Part } from '../account.tsx';
import type { Lasts } from '../bridge.ts';
import type { ChatRow } from '../list/rows.ts';
import { tinted } from '../tint.tsx';
import './muting.css';

const choices: readonly [Lasts, string][] = [
  ['8h', '8 horas'],
  ['1w', '1 semana'],
  ['always', 'Sempre'],
];

/** Asks for how long a chat is muted, and mutes it. */
export function Muting({
  chat,
  part: { account, color, mutes, doing },
  onClose,
}: {
  chat: ChatRow;
  part: Part;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [lasts, setLasts] = useState<Lasts>('8h');
  useEffect(() => dialog.current!.showModal(), []);
  return (
    <dialog
      ref={dialog}
      {...tinted(color, 'muting')}
      aria-labelledby="muting-title"
      aria-describedby="muting-where"
      onClose={onClose}
      onKeyDown={(event) => {
        // The keys of the list around it are not for this window.
        event.stopPropagation();
        // The Enter that opened it, still held, does not answer it.
        if (event.key === 'Enter' && event.repeat) event.preventDefault();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void mutes.set(account.account, chat.jids, lasts, doing);
          dialog.current!.close();
        }}
      >
        <h2 id="muting-title">Silenciar notificações</h2>
        <p id="muting-where">
          Vale só para as notificações deste app neste computador, sem mudar
          nada no WhatsApp.
        </p>
        {choices.map(([value, name]) => (
          <label key={value}>
            <input
              type="radio"
              name="lasts"
              checked={lasts === value}
              onChange={() => setLasts(value)}
            />
            {name}
          </label>
        ))}
        <footer>
          <button type="button" onClick={() => dialog.current!.close()}>
            Cancelar
          </button>
          <button type="submit">Silenciar</button>
        </footer>
      </form>
    </dialog>
  );
}

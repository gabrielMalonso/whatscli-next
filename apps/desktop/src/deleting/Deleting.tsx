import { useEffect, useRef } from 'react';
import { deletable } from '../actions/doing.ts';
import type { Doing } from '../actions/doing.ts';
import type { ChatAddress } from '../conversation/address.ts';
import type { Message } from '../conversation/message.ts';
import './deleting.css';

/**
 * Asks before deleting, because nothing brings a message back. For everyone only when all of
 * them can be.
 */
export function Deleting({
  messages,
  chat,
  online,
  doing,
  reread,
  onClose,
}: {
  /** From the oldest to the newest, which is the order they go. */
  messages: readonly Message[];
  chat: ChatAddress;
  online: boolean;
  doing: Doing;
  reread: (key: string) => Promise<void>;
  /** `done` is false when the person gave up. */
  onClose: (done: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const done = useRef(false);
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    dialog.current!.showModal();
    // It gave the keyboard to the first button, where Enter would delete.
    cancel.current!.focus();
  }, []);
  const found = messages.map((message) => ({
    message,
    can: deletable(message, chat),
  }));
  const chosen = found.flatMap(({ message, can }) =>
    can ? [{ message, target: can.target }] : [],
  );
  const everyone = found.every(({ can }) => can?.everyone);
  const run = (whom: 'everyone' | 'me') => {
    if (done.current) return;
    done.current = true;
    void doing.delete(chosen, whom, online, reread);
    dialog.current!.close();
  };
  return (
    <dialog
      ref={dialog}
      className="deleting"
      aria-labelledby="deleting-title"
      onClose={() => onClose(done.current)}
    >
      <h2 id="deleting-title">
        {messages.length === 1
          ? 'Deseja apagar a mensagem?'
          : 'Deseja apagar as mensagens?'}
      </h2>
      {!online && <p role="status">Sem conexão com o WhatsApp.</p>}
      <footer>
        {everyone && (
          <button
            type="button"
            disabled={!online}
            onClick={() => run('everyone')}
          >
            Apagar para todos
          </button>
        )}
        <button
          type="button"
          disabled={!online || !chosen.length}
          onClick={() => run('me')}
        >
          Apagar para mim
        </button>
        <button
          ref={cancel}
          type="button"
          onClick={() => dialog.current!.close()}
        >
          Cancelar
        </button>
      </footer>
    </dialog>
  );
}

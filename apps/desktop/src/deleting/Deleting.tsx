import { useRef } from 'react';
import type { MouseEvent } from 'react';
import { deletable } from '../actions/doing.ts';
import type { Doing } from '../actions/doing.ts';
import { Asking, Which } from '../asking/Asking.tsx';
import type { ChatAddress } from '../conversation/address.ts';
import type { Message } from '../conversation/message.ts';
import { shut } from '../modal/Modal.tsx';
import { lineOf } from '../pinning/PinnedBar.tsx';

/**
 * Asks before deleting, because nothing brings a message back. For everyone only when all of
 * them can be.
 */
export function Deleting({
  messages,
  chat,
  online,
  doing,
  name,
  reread,
  onClose,
}: {
  /** From the oldest to the newest, which is the order they go. */
  messages: readonly Message[];
  chat: ChatAddress;
  online: boolean;
  doing: Doing;
  /** What a mention is called. */
  name: (jid: string) => string;
  reread: (key: string) => Promise<void>;
  /** `done` is false when the person gave up. */
  onClose: (done: boolean) => void;
}) {
  const done = useRef(false);
  const found = messages.map((message) => ({
    message,
    can: deletable(message, chat),
  }));
  const chosen = found.flatMap(({ message, can }) =>
    can ? [{ message, target: can.target }] : [],
  );
  const everyone = found.every(({ can }) => can?.everyone);
  const run =
    (whom: 'everyone' | 'me') =>
    ({ currentTarget }: MouseEvent) => {
      if (done.current) return;
      done.current = true;
      void doing.delete(chosen, whom, online, reread);
      shut(currentTarget);
    };
  const [first, ...others] = messages;
  return (
    <Asking
      title={
        others.length
          ? `Apagar ${messages.length} mensagens?`
          : 'Apagar mensagem?'
      }
      careful
      answers={
        <>
          <button
            type="button"
            className="bad"
            aria-label="Apagar para mim"
            disabled={!online || !chosen.length}
            onClick={run('me')}
          >
            {everyone ? 'Para mim' : 'Apagar para mim'}
          </button>
          {everyone && (
            <button
              type="button"
              className="bad"
              aria-label="Apagar para todos"
              disabled={!online}
              onClick={run('everyone')}
            >
              Para todos
            </button>
          )}
        </>
      }
      onClose={() => onClose(done.current)}
    >
      {first && !others.length && <Which line={lineOf(first, name)} />}
      {!online && <p role="status">Sem conexão com o WhatsApp.</p>}
    </Asking>
  );
}

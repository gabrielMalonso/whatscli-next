import { useEffect, useRef, useState } from 'react';
import { reactable } from '../actions/doing.ts';
import type { Doing } from '../actions/doing.ts';
import type { PinDuration } from '../bridge.ts';
import type { ChatAddress } from '../conversation/address.ts';
import type { Message } from '../conversation/message.ts';
import { lineOf } from './PinnedBar.tsx';
import './pinning.css';

/** As many as WhatsApp keeps in a chat. */
const most = 4;
const durations: [PinDuration, string][] = [
  ['24h', '24 horas'],
  ['7d', '7 dias'],
  ['forever', 'Sempre'],
];

/** Asks for how long to pin a message, and before one gives its place to it. */
export function Pinning({
  message,
  pinned,
  chat,
  online,
  doing,
  name,
  reread,
  onClose,
}: {
  message: Message;
  /** Those pinned now, the newest message first. */
  pinned: readonly Message[];
  chat: ChatAddress;
  online: boolean;
  doing: Doing;
  name: (jid: string) => string;
  reread: (key: string) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const done = useRef(false);
  const [duration, setDuration] = useState<PinDuration>('7d');
  useEffect(() => {
    dialog.current!.showModal();
    // It gave the keyboard to the first one, not to the chosen one.
    dialog.current!.querySelector<HTMLElement>('input:checked')!.focus();
  }, []);
  const others = pinned.filter(({ key }) => key !== message.key);
  const oldest = others.length < most ? undefined : others.at(-1);
  const named = (one: Message | undefined) => {
    const target = one && reactable(one, chat);
    return target ? { message: one, target } : null;
  };
  const [chosen, over] = [named(message), named(oldest)];
  const possible = online && chosen && (!oldest || over);
  return (
    <dialog
      ref={dialog}
      className="pinning"
      aria-labelledby="pinning-title"
      onClose={onClose}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!possible || done.current) return;
          done.current = true;
          void doing.pinMessage(chosen, duration, online, reread, over);
          dialog.current!.close();
        }}
      >
        <h2 id="pinning-title">
          {oldest
            ? 'Deseja substituir a mensagem fixada mais antiga?'
            : 'Defina por quanto tempo a mensagem ficará fixada'}
        </h2>
        <p>Todos na conversa veem. Você pode desafixar quando quiser.</p>
        {durations.map(([value, label]) => (
          <label key={value}>
            <input
              type="radio"
              name="duration"
              checked={value === duration}
              onChange={() => setDuration(value)}
            />
            {label}
          </label>
        ))}
        {oldest && (
          <p className="warning">
            {over
              ? `A conversa já tem ${most} mensagens fixadas. Esta será desafixada: “${lineOf(oldest, name)}”`
              : `A conversa já tem ${most} mensagens fixadas. Desafixe uma antes, no celular.`}
          </p>
        )}
        {!online && (
          <p className="warning" role="status">
            Sem conexão com o WhatsApp.
          </p>
        )}
        <footer>
          <button type="submit" disabled={!possible}>
            {oldest ? 'Substituir' : 'Fixar'}
          </button>
          <button type="button" onClick={() => dialog.current!.close()}>
            Cancelar
          </button>
        </footer>
      </form>
    </dialog>
  );
}

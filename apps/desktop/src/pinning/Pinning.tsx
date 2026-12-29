import { useEffect, useRef, useState } from 'react';
import { reactable } from '../actions/doing.ts';
import type { Change, Doing } from '../actions/doing.ts';
import type { PinDuration } from '../bridge.ts';
import type { ChatAddress } from '../conversation/address.ts';
import { pinKey } from '../conversation/message.ts';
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
  changing,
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
  changing: ReadonlyMap<string, Change>;
  name: (jid: string) => string;
  reread: (key: string) => Promise<void>;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const done = useRef(false);
  const [duration, setDuration] = useState<PinDuration>('7d');
  const others = pinned.filter((one) => pinKey(one) !== pinKey(message));
  const oldest = others.length < most ? undefined : others.at(-1);
  /** The one that the person was asked about: the pins can change under the click. */
  const [asked, setAsked] = useState(oldest?.key);
  useEffect(() => {
    dialog.current!.showModal();
    // It gave the keyboard to the first choice. Enter pins for the chosen time, but takes no
    // message of anyone out without a look.
    if (asked) cancel.current!.focus();
    else dialog.current!.querySelector<HTMLElement>('input:checked')!.focus();
    // Only as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const named = (one: Message | undefined) => {
    const target = one && reactable(one, chat);
    return target ? { message: one, target } : null;
  };
  const [chosen, over] = [named(message), named(oldest)];
  const isBusy = (one: Message) => changing.has(one.key);
  const problem = !online
    ? 'Sem conexão com o WhatsApp.'
    : !chosen || pinned.length > others.length
      ? 'Esta mensagem não pode mais ser fixada.'
      : [message, ...(oldest ? [oldest] : [])].some(isBusy)
        ? 'A mudança anterior ainda está a caminho.'
        : oldest && (!over || doing.isUnsurePin(oldest, false))
          ? 'Desafixe uma antes, no celular.'
          : null;
  return (
    <dialog
      ref={dialog}
      className="pinning"
      aria-labelledby="pinning-title"
      onClose={onClose}
    >
      <form
        onKeyDown={(event) => {
          // Held since the menu, it is still for the menu.
          if (event.repeat && event.key === 'Enter') event.preventDefault();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (asked !== oldest?.key) return setAsked(oldest?.key);
          if (!chosen || problem || done.current) return;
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
            {`A conversa já tem ${most} mensagens fixadas. Esta será desafixada: “${lineOf(oldest, name)}”`}
          </p>
        )}
        {(problem || asked !== oldest?.key) && (
          <p className="warning" role="status">
            {problem ??
              'As mensagens fixadas mudaram. Confira e clique de novo.'}
          </p>
        )}
        <footer>
          <button type="submit" disabled={problem !== null}>
            {oldest ? 'Substituir' : 'Fixar'}
          </button>
          <button
            ref={cancel}
            type="button"
            onClick={() => dialog.current!.close()}
          >
            Cancelar
          </button>
        </footer>
      </form>
    </dialog>
  );
}

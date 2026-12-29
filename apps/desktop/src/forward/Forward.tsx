import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent } from 'react';
import { Whose } from '../account.tsx';
import type { Named } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import { call } from '../bridge.ts';
import { composing } from '../conversation/typing.ts';
import { Avatar } from '../list/Avatar.tsx';
import { Icon } from '../list/icons.tsx';
import type { ChatRow } from '../list/rows.ts';
import { formatPhone } from '../list/text.ts';
import { mostChats } from './forwarding.ts';
import type { Forwarding, Source } from './forwarding.ts';
import { Recipients } from './recipients.ts';
import './forward.css';

const same = (one: ChatRow, other: ChatRow) =>
  one.jids.some((jid) => other.jids.includes(jid));

/** What tells two chats of the same name apart. */
const underName = ({ jid, phone, title }: ChatRow): string => {
  if (jid.endsWith('@g.us')) return 'Grupo';
  const number = phone && formatPhone(phone);
  return number && number !== title ? number : '';
};

/** Chooses who gets the messages. Only chats of its own account, and nothing leaves until "Enviar". */
export function Forward({
  account,
  whose,
  sources,
  forwarding,
  onClose,
}: {
  account: AccountView;
  /** Says the account, when others are in the same list. */
  whose: Named | null;
  /** In the order they go. */
  sources: readonly Source[];
  forwarding: Forwarding;
  onClose: (sent: boolean) => void;
}) {
  const id = account.account;
  const dialog = useRef<HTMLDialogElement>(null);
  const sent = useRef(false);
  const [recipients] = useState(
    () => new Recipients((command) => call(id, command)),
  );
  useSyncExternalStore(recipients.subscribe, recipients.snapshot);
  const [chosen, setChosen] = useState<readonly ChatRow[]>([]);
  const [text, setText] = useState('');
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    dialog.current!.showModal();
    search.current!.focus();
  }, []);
  const { rows, more } = recipients.found;
  const { query, problem, reading } = recipients;
  const online = account.status === 'connected' && !!account.online;
  const full = chosen.length >= mostChats;
  const toggle = (row: ChatRow) =>
    setChosen((before) =>
      before.some((item) => same(item, row))
        ? before.filter((item) => !same(item, row))
        : before.length < mostChats
          ? [...before, row]
          : before,
    );
  const send = () => {
    if (sent.current || !chosen.length || !online) return;
    sent.current = true;
    forwarding.send(sources, chosen, text);
    dialog.current?.close();
  };
  /** The arrows go from the search to the chats, and among them. */
  const onArrow = (event: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || composing(event.nativeEvent)) return;
    const stops = [
      ...dialog.current!.querySelectorAll<HTMLInputElement>(
        '.search input, .recipients input:enabled',
      ),
    ];
    const next = stops[stops.indexOf(event.target as HTMLInputElement) + step];
    event.preventDefault();
    next?.focus();
  };
  return (
    <dialog
      ref={dialog}
      className="forward"
      aria-labelledby="forward-title"
      onClose={() => onClose(sent.current)}
    >
      <header>
        <button
          type="button"
          aria-label="Fechar"
          onClick={() => dialog.current?.close()}
        >
          <Icon name="close" />
        </button>
        <h2 id="forward-title">
          {sources.length > 1
            ? 'Encaminhar mensagens para'
            : 'Encaminhar mensagem para'}
        </h2>
        {whose && <Whose part={whose} />}
      </header>
      <div className="search" onKeyDown={onArrow}>
        <Icon name="search" />
        <input
          ref={search}
          type="text"
          aria-label="Pesquisar conversas"
          placeholder="Pesquisar"
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={(event) => recipients.search(event.target.value)}
        />
      </div>
      <div className="recipients" onKeyDown={onArrow}>
        <h3>{query.trim() ? 'Conversas' : 'Conversas recentes'}</h3>
        {rows.map((row) => {
          const checked = chosen.some((item) => same(item, row));
          const under = underName(row);
          return (
            <label key={row.jid} className="recipient">
              <input
                type="checkbox"
                checked={checked}
                disabled={full && !checked}
                onChange={() => toggle(row)}
              />
              <Avatar
                account={id}
                jid={row.jid}
                name={row.named ? row.title : null}
              />
              <span>
                <bdi className={row.named ? 'title' : 'title unnamed'}>
                  {row.title}
                </bdi>{' '}
                {under && <span className="under">{under}</span>}
              </span>
            </label>
          );
        })}
        <p className="none" role="status">
          {problem
            ? `Não deu para ler as conversas. ${problem}`
            : reading
              ? 'Carregando conversas…'
              : !rows.length
                ? 'Nenhuma conversa com esse nome ou número.'
                : more && query.trim()
                  ? 'Há outras. Escreva mais do nome para achar.'
                  : ''}
        </p>
        {problem && (
          <button type="button" onClick={recipients.retry}>
            Tentar de novo
          </button>
        )}
      </div>
      {chosen.length > 0 && (
        <footer>
          <p>
            <bdi>{chosen.map(({ title }) => title).join(', ')}</bdi>
            {full && <span> Até {mostChats} conversas por vez.</span>}
            {!online && <span role="status"> Sem conexão com o WhatsApp.</span>}
          </p>
          <textarea
            rows={2}
            dir="auto"
            aria-label="Adicione uma mensagem"
            placeholder="Adicione uma mensagem"
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (composing(event.nativeEvent)) return;
              if (event.key !== 'Enter' || event.shiftKey) return;
              event.preventDefault();
              if (!event.repeat) send();
            }}
          />
          <button
            type="button"
            className="send"
            aria-label="Enviar"
            disabled={!online}
            onClick={send}
          >
            <Icon name="send" />
          </button>
        </footer>
      )}
    </dialog>
  );
}

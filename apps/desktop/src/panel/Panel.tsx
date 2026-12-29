import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import { Whose } from '../account.tsx';
import type { Named } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import { copyText } from '../actions/copy.ts';
import type { Doing } from '../actions/doing.ts';
import { call } from '../bridge.ts';
import { goneText, mediaKind, whenLabel } from '../conversation/message.ts';
import type { Message, Times } from '../conversation/message.ts';
import { isPerson } from '../conversation/people.ts';
import type { People } from '../conversation/people.ts';
import { record } from '../json.ts';
import { Avatar } from '../list/Avatar.tsx';
import { Found } from '../list/Found.tsx';
import { Icon } from '../list/icons.tsx';
import { number } from '../list/rows.ts';
import { listTime, safeText, saidWithNames, unnamed } from '../list/text.ts';
import { ChatSearch } from './search.ts';
import './panel.css';

/** Or the message that the panel is about. */
export type PanelKind = 'details' | 'search' | Message;

type Props = {
  account: AccountView;
  /** Says the account, when others are in the same list. */
  whose: Named | null;
  people: People;
  doing: Doing;
  jid: string;
  title: string;
  onKind: (kind: PanelKind) => void;
  onClose: () => void;
  /** Goes to a message of this conversation. */
  onOpen: (messageId: string) => void;
};

export const detailsName = (jid: string): string =>
  jid.endsWith('@g.us')
    ? 'Dados do grupo'
    : isPerson(jid)
      ? 'Dados do contato'
      : 'Dados da conversa';

/** Beside the conversation, or over it when there is no room. It only reads. */
export function Panel({ kind, ...props }: Props & { kind: PanelKind }) {
  const { onClose } = props;
  useEffect(() => {
    // After whoever has a use for the key: the text box, the list, a menu.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // It belongs to an accent or another input method still being typed.
      if (event.isComposing || event.keyCode === 229) return;
      if (document.querySelector('dialog[open], [role=menu]')) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  if (kind === 'details') return <Details {...props} />;
  if (kind === 'search') return <Search {...props} />;
  return <About {...props} message={kind} />;
}

function Frame({
  name,
  whose,
  onClose,
  children,
}: {
  name: string;
  whose: Named | null;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <section className="panel" aria-label={name}>
      <header>
        <button type="button" aria-label="Fechar painel" onClick={onClose}>
          <Icon name="close" />
        </button>
        <h2>{name}</h2>
        {whose && <Whose part={whose} />}
      </header>
      {children}
    </section>
  );
}

function Details({
  account,
  whose,
  people,
  doing,
  jid,
  title,
  onKind,
  onClose,
}: Props) {
  useSyncExternalStore(people.subscribe, people.snapshot);
  const named = title !== unnamed(jid);
  const phone = isPerson(jid) ? people.phone(jid) : null;
  const conflict = people.conflict(jid);
  const about = isPerson(jid) ? people.about(jid) : null;
  return (
    <Frame name={detailsName(jid)} whose={whose} onClose={onClose}>
      <div className="body">
        <div className="card">
          <Avatar jid={jid} name={named ? title : null} />
          <h3 className={named ? undefined : 'unnamed'} dir="auto">
            {title}
          </h3>
          {conflict ? (
            <p>Número em conflito: há provas diferentes sobre quem é.</p>
          ) : (
            phone && phone !== title && <p>{phone}</p>
          )}
          {jid.endsWith('@g.us') && <Members account={account} jid={jid} />}
        </div>
        <div className="acts">
          <button type="button" onClick={() => onKind('search')}>
            <Icon name="search" /> Buscar
          </button>
          {phone && !conflict && (
            <button type="button" onClick={() => void copyText(phone, doing)}>
              <Icon name="copy" /> Copiar número
            </button>
          )}
        </div>
        {about && (
          <div className="about">
            <h4>Recado</h4>
            <p dir="auto">{about}</p>
          </div>
        )}
      </div>
    </Frame>
  );
}

/** The runtime asks WhatsApp each time, so without a connection nobody knows. */
function Members({ account, jid }: { account: AccountView; jid: string }) {
  const id = account.account;
  const online = account.status === 'connected' && !!account.online;
  const [turn, setTurn] = useState(0);
  const [count, setCount] = useState<number | 'failed' | null>(null);
  useEffect(() => {
    if (!online) return;
    let wanted = true;
    void (async () => {
      const answer = await call(id, { command: 'group', jid }).catch(
        () => null,
      );
      if (wanted)
        setCount(number(record(answer)?.participantCount) || 'failed');
    })();
    return () => {
      wanted = false;
    };
  }, [id, jid, online, turn]);
  if (typeof count === 'number')
    return (
      <p>
        Grupo · {count} {count === 1 ? 'membro' : 'membros'}
      </p>
    );
  if (!online)
    return <p>Grupo. Sem conexão, não se sabe quantos membros tem.</p>;
  if (count === null) return <p>Grupo</p>;
  return (
    <p>
      Grupo. Não foi possível saber quantos membros tem.{' '}
      <button
        type="button"
        onClick={() => {
          setCount(null);
          setTurn(turn + 1);
        }}
      >
        Tentar de novo
      </button>
    </p>
  );
}

/** Who was seen to receive an own message, or when. */
function About({
  message,
  account,
  whose,
  people,
  onClose,
}: Props & { message: Message }) {
  useSyncExternalStore(people.subscribe, people.snapshot);
  const { text, mentions, contentType, timestamp, deletion } = message;
  return (
    <Frame name="Dados da mensagem" whose={whose} onClose={onClose}>
      <div className="body">
        <div className="about said">
          <p dir="auto">
            {deletion
              ? goneText(deletion)
              : text
                ? saidWithNames(safeText(text), mentions, people.mentioned)
                : (mediaKind(contentType)?.[1] ?? 'Mensagem')}
          </p>
          {timestamp !== null && (
            <time>{new Date(timestamp * 1000).toLocaleString('pt-BR')}</time>
          )}
        </div>
        {/* With its content, the runtime also withholds who received it. */}
        {!deletion &&
          (isPerson(message.jid) ? (
            <Moments
              times={message.times}
              hidden={account.readReceipts === false}
            />
          ) : (
            <Counts receipts={message.receipts} />
          ))}
      </div>
    </Frame>
  );
}

/** In a direct chat. As in WhatsApp Web, a dash is where there is no time. */
function Moments({ times, hidden }: { times: Times; hidden: boolean }) {
  const now = new Date();
  const when = (time: number | null) => (time ? whenLabel(time, now) : '-');
  const { delivered, read, played } = times;
  return (
    <>
      <div className="about">
        <ul>
          {/* The setting is not about voice messages, says WhatsApp's help. */}
          {played && (
            <li>
              <Icon name="audio" tone="read" /> Reproduzida
              <time>{when(played)}</time>
            </li>
          )}
          <li>
            <Icon name="delivered" tone="read" /> Lida
            <time>{when(hidden ? null : read)}</time>
          </li>
          <li>
            <Icon name="delivered" /> Entregue
            <time>{when(delivered)}</time>
          </li>
        </ul>
      </div>
      <p className="note">
        {hidden
          ? 'As confirmações de leitura desta conta estão desligadas, e o WhatsApp então não mostra se a mensagem foi lida.'
          : (!read || !delivered) &&
            'O traço quer dizer que esta conta não viu a hora. Mensagens antigas podem não ter esse registro.'}
      </p>
    </>
  );
}

/** In a group. The ticks would say that everyone did. */
function Counts({ receipts }: Pick<Message, 'receipts'>) {
  return (
    <>
      <div className="about">
        {receipts ? (
          <ul>
            <li>
              <Icon name="delivered" tone="read" /> Lida por {receipts.read}
            </li>
            <li>
              <Icon name="delivered" /> Entregue a {receipts.delivered}
            </li>
          </ul>
        ) : (
          <p>Ainda não se viu ninguém receber.</p>
        )}
      </div>
      <p className="note">
        Conta só quem esta conta viu receber ou ler. O grupo pode ter mais
        gente, e mensagens antigas podem não ter esse registro.
      </p>
    </>
  );
}

function Search({
  account,
  whose,
  people,
  jid,
  title,
  onClose,
  onOpen,
}: Props) {
  useSyncExternalStore(people.subscribe, people.snapshot);
  const [search] = useState(() => new ChatSearch(call, account.account, jid));
  const { typed, query, hits, state, problem } = useSyncExternalStore(
    search.subscribe,
    search.snapshot,
  );
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => input.current!.focus(), []);
  useEffect(
    () =>
      people.want(
        hits.flatMap(({ brief: { participant, mentions } }) => [
          ...(participant ? [participant] : []),
          ...mentions,
        ]),
      ),
    [people, hits],
  );
  const now = new Date();
  return (
    <Frame name="Buscar na conversa" whose={whose} onClose={onClose}>
      <div className="search">
        <Icon name="search" />
        <input
          ref={input}
          type="text"
          role="searchbox"
          aria-label="Buscar nesta conversa"
          placeholder="Buscar"
          autoComplete="off"
          spellCheck={false}
          value={typed}
          onChange={(event) => search.write(event.target.value)}
        />
        {typed && (
          <button
            type="button"
            aria-label="Limpar busca"
            onClick={() => {
              search.write('');
              input.current!.focus();
            }}
          >
            <Icon name="close" />
          </button>
        )}
      </div>
      <div
        className="body"
        onScroll={({
          currentTarget: { scrollHeight, scrollTop, clientHeight },
        }) => {
          if (
            state === 'more' &&
            scrollHeight - scrollTop - clientHeight < clientHeight
          )
            search.more();
        }}
      >
        <ol>
          {hits.map(({ key, brief, text }) => (
            <li key={key}>
              <button
                type="button"
                className="hit"
                onClick={() => onOpen(brief.id)}
              >
                <span className="author">
                  <bdi>
                    {brief.fromMe
                      ? 'Você'
                      : brief.participant
                        ? people.name(brief.participant)
                        : title}
                  </bdi>
                  <time>{listTime(brief.timestamp, now)}</time>
                </span>
                <Found
                  brief={brief}
                  text={text}
                  query={query}
                  name={people.mentioned}
                />
              </button>
            </li>
          ))}
        </ol>
        <p className="note" role="status">
          {!query
            ? 'Busca nas mensagens guardadas desta conversa. Os acentos contam.'
            : state === 'reading'
              ? 'Buscando…'
              : state === 'failed'
                ? problem
                : !hits.length && 'Nenhuma mensagem encontrada.'}
        </p>
        {state === 'failed' && (
          <button type="button" className="again" onClick={search.more}>
            Tentar de novo
          </button>
        )}
      </div>
    </Frame>
  );
}

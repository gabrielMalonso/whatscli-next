import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Named } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import { copyText } from '../actions/copy.ts';
import type { Doing } from '../actions/doing.ts';
import { call } from '../bridge.ts';
import type { History } from '../conversation/history.ts';
import { goneText, mediaKind, whenLabel } from '../conversation/message.ts';
import type { Message, Times } from '../conversation/message.ts';
import { isPerson } from '../conversation/people.ts';
import type { People } from '../conversation/people.ts';
import { Text } from '../conversation/Text.tsx';
import { composing } from '../conversation/typing.ts';
import { Avatar } from '../list/Avatar.tsx';
import { Found } from '../list/Found.tsx';
import { Icon } from '../list/icons.tsx';
import type { Brief } from '../list/previews.ts';
import { ownJid } from '../list/pictures.ts';
import { unnamed } from '../list/text.ts';
import { Author, Frame, Hint } from './Frame.tsx';
import { Description, GroupLine, Members, useGroup } from './Group.tsx';
import type { Member } from './group.ts';
import { Person } from './Person.tsx';
import { someoneOf } from './someone.ts';
import { Shared, sharedName } from './Shared.tsx';
import { Seen } from './Seen.tsx';
import { ChatSearch } from './search.ts';
import './panel.css';

/** Or who wrote a message, or the message that the panel is about. */
export type PanelKind =
  'details' | 'search' | 'shared' | { person: string } | Message;

type Props = {
  account: AccountView;
  /** Says the account, when others are in the same list. */
  whose: Named | null;
  people: People;
  doing: Doing;
  jid: string;
  title: string;
  history: History;
  /** Whether the conversation is on screen. */
  shown: boolean;
  onKind: (kind: PanelKind) => void;
  onClose: () => void;
  /** Goes to a message of this conversation. */
  onOpen: (messageId: string) => void;
  /** Goes to another chat of the account. */
  onChat: (jid: string) => void;
};

export const detailsName = (jid: string): string =>
  jid.endsWith('@g.us')
    ? 'Dados do grupo'
    : isPerson(jid)
      ? 'Dados do contato'
      : 'Dados da conversa';

/** Beside the conversation, or over it when there is no room. It only reads. */
export function Panel({ kind, ...props }: Props & { kind: PanelKind }) {
  const { onClose, people } = props;
  useSyncExternalStore(people.subscribe, people.snapshot);
  useEffect(() => {
    // After whoever has a use for the key: the text box, the list, a menu.
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (composing(event)) return;
      if (document.querySelector('dialog[open], .menu')) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  if (kind === 'details') return <Details {...props} />;
  if (kind === 'search') return <Search {...props} />;
  if (kind === 'shared')
    return <Shared {...props} onBack={() => props.onKind('details')} />;
  if ('person' in kind)
    return (
      <Person
        key={kind.person}
        {...props}
        someone={someoneOf(people, kind.person)}
      />
    );
  return <About key={kind.key} {...props} message={kind} />;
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
  onChat,
}: Props) {
  useSyncExternalStore(people.subscribe, people.snapshot);
  const named = title !== unnamed(jid);
  const phone = isPerson(jid) ? people.phone(jid) : null;
  const conflict = people.conflict(jid);
  const asked = useGroup(account, jid);
  const { description, members } = asked.group ?? {};
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<Member | null>(null);
  const [open, setOpen] = useState(false);
  const body = useRef<HTMLDivElement>(null);
  const place = useRef(0);
  useLayoutEffect(() => {
    if (open || !body.current) return;
    body.current.scrollTop = place.current;
    // Who was open, or all of it: the keys scroll it, and Tab goes on from there.
    (
      body.current.querySelector<HTMLElement>('[data-last]') ?? body.current
    ).focus({ preventScroll: true });
  }, [open]);
  const about = isPerson(jid) ? people.about(jid) : null;
  if (chosen && open)
    return (
      <Person
        someone={chosen}
        account={account}
        whose={whose}
        people={people}
        doing={doing}
        onChat={onChat}
        onBack={() => setOpen(false)}
        onClose={onClose}
      />
    );
  return (
    <Frame name={detailsName(jid)} whose={whose} onClose={onClose}>
      <div
        ref={body}
        className="body"
        role="group"
        aria-label="Detalhes"
        tabIndex={0}
      >
        <div className="card">
          <Avatar
            account={account.account}
            jid={jid}
            name={named ? title : null}
          />
          <h3 className={named ? undefined : 'unnamed'} dir="auto">
            {title}
          </h3>
          {conflict ? (
            <p>Número em conflito: há provas diferentes sobre quem é.</p>
          ) : (
            phone && phone !== title && <p>{phone}</p>
          )}
          {jid.endsWith('@g.us') && <GroupLine {...asked} />}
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
          <button type="button" onClick={() => onKind('shared')}>
            <Icon name="image" /> {sharedName}
          </button>
        </div>
        {about && (
          <div className="about">
            <h4>Recado</h4>
            <p dir="auto">{about}</p>
          </div>
        )}
        {description && <Description text={description} />}
        {members && (
          <Members
            account={account.account}
            members={members}
            query={query}
            last={chosen}
            onQuery={setQuery}
            onChoose={(member) => {
              place.current = body.current!.scrollTop;
              setChosen(member);
              setOpen(true);
            }}
          />
        )}
      </div>
    </Frame>
  );
}

/** Who was seen to receive an own message, or when. */
function About({
  message,
  account,
  whose,
  people,
  history,
  onClose,
}: Props & { message: Message }) {
  useSyncExternalStore(people.subscribe, people.snapshot);
  const { text, mentions, contentType, timestamp, deletion } = message;
  return (
    <Frame name="Dados da mensagem" whose={whose} onClose={onClose}>
      {/* The conversation gives it the keyboard as it opens, and the keys scroll it. */}
      <div className="body" role="group" aria-label="Detalhes" tabIndex={0}>
        <div className="message">
          <div className="whole" dir="auto">
            {deletion ? (
              goneText(deletion)
            ) : text ? (
              <Text text={text} mentions={mentions} />
            ) : (
              (mediaKind(contentType)?.[1] ?? 'Mensagem')
            )}
          </div>
          {timestamp !== null && (
            <time>{whenLabel(timestamp * 1000, new Date())}</time>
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
            <Seen
              account={account}
              history={history}
              people={people}
              message={message}
            />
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
      <p className="hint">
        {hidden
          ? 'As confirmações de leitura desta conta estão desligadas, e o WhatsApp então não mostra se a mensagem foi lida.'
          : (!read || !delivered) &&
            'O traço quer dizer que esta conta não viu a hora. Mensagens antigas podem não ter esse registro.'}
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
  const pictureOf = ({ fromMe, participant }: Brief) => {
    if (fromMe) return { jid: ownJid(account.account), name: 'Você' };
    if (participant)
      return { jid: participant, name: people.known(participant) };
    return { jid, name: title === unnamed(jid) ? null : title };
  };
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
            className="only-icon"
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
        <ol className="found">
          {hits.map(({ key, brief, text }) => (
            <li key={key}>
              <button
                type="button"
                className="hit"
                onClick={() => onOpen(brief.id)}
              >
                <Avatar {...pictureOf(brief)} account={account.account} />
                <span className="who">
                  <Author
                    message={brief}
                    people={people}
                    title={title}
                    now={now}
                  />
                  <Found
                    brief={brief}
                    text={text}
                    query={query}
                    name={people.mentioned}
                  />
                </span>
              </button>
            </li>
          ))}
        </ol>
        <Hint icon={state === 'done' && !hits.length && 'search'}>
          {!query
            ? 'Os acentos contam'
            : state === 'reading'
              ? 'Buscando…'
              : state === 'failed'
                ? problem
                : !hits.length && `Nada para “${query}”`}
        </Hint>
        {state === 'failed' && (
          <button type="button" className="again" onClick={search.more}>
            Tentar de novo
          </button>
        )}
      </div>
    </Frame>
  );
}

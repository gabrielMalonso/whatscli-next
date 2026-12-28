import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from 'react';
import type { RefObject } from 'react';
import type { AccountView } from '../accounts.ts';
import { call, onChanged } from '../bridge.ts';
import { hue, unnamed } from '../list/text.ts';
import { Composer } from './Composer.tsx';
import { MediaScene } from '../media/Media.tsx';
import { Histories } from './history.ts';
import type { History } from './history.ts';
import { itemsOf } from './message.ts';
import type { Item, Message, Sender } from './message.ts';
import { isPerson } from './people.ts';
import type { People } from './people.ts';
import { Row } from './Row.tsx';
import { Scroller } from './Scroller.tsx';
import { quotable, withOutgoing } from './writing.ts';
import type { Writing } from './writing.ts';
import './conversation.css';

type Props = {
  account: AccountView;
  people: People;
  writing: Writing;
  /** The text box, for whoever opens the chat to give it the keyboard. */
  box: RefObject<HTMLTextAreaElement | null>;
  jid: string;
  /** What the list calls it, until its own name is read. */
  title: string;
  /** The message to open at, or null for the newest. */
  messageId: string | null;
  /** Whether it is on screen: in a narrow window the list can be instead. */
  shown: boolean;
  /** Changes when the same message is chosen again. */
  turn: number;
};

const histories = new Histories(call);

/** One chat. Opening it marks nothing read; it sends only what the person writes in it. */
export function Conversation({ jid, ...props }: Props) {
  const id = props.account.account;
  const history = histories.of(props.people, id, jid);
  return <Open key={`${id} ${history.jid}`} {...props} history={history} />;
}

function late({ status, online, reason }: AccountView): string | null {
  if (status !== 'connected')
    return `As mensagens podem estar atrasadas.\n${reason ?? 'Conta desconectada.'}`;
  return online
    ? null
    : 'O runtime está sem conexão com o WhatsApp. As mensagens podem estar atrasadas.';
}

function Open({
  account,
  people,
  writing,
  box,
  history,
  title: listed,
  messageId,
  turn,
  shown,
}: Omit<Props, 'jid'> & { history: History }) {
  const id = account.account;
  const { jid } = history;
  const view = useSyncExternalStore(history.subscribe, history.snapshot);
  const version = useSyncExternalStore(people.subscribe, people.snapshot);
  const connected = account.status === 'connected';

  useEffect(() => {
    history.setOpen(true);
    return () => history.setOpen(false);
  }, [history]);
  useEffect(() => {
    if (!connected) return;
    history.refresh();
    return onChanged(id, history.refresh);
  }, [history, id, connected]);
  useEffect(() => {
    if (messageId !== null) history.seek(messageId, turn);
  }, [history, messageId, turn]);

  // Not only `people`: its answers change with each version.
  const senderOf = useCallback(
    (message: Message): Sender =>
      !message.fromMe
        ? 'other'
        : message.id !== null && people.isAgent(message.id)
          ? 'agent'
          : 'own',
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [people, version],
  );
  // Both addresses of a proven person, and only those the runtime named.
  const joined = view.chat?.joined ?? [];
  const named = (joined.includes(jid) ? joined : [jid]).join(' ');
  const jids = useMemo(() => named.split(' '), [named]);
  const outbox = useSyncExternalStore(writing.subscribe, writing.outbox);
  const outgoing = useMemo(
    () => outbox.filter((item) => jids.includes(item.jid)),
    [outbox, jids],
  );
  const { messages, hasOlder, loaded } = view;
  const keyOf = useCallback(
    (messageId: string) => people.keyOf(messageId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [people, version],
  );
  const items = useMemo(
    () =>
      itemsOf(
        withOutgoing(messages, outgoing, id, hasOlder, keyOf),
        senderOf,
        new Date(),
      ),
    [messages, outgoing, id, hasOlder, keyOf, senderOf],
  );
  useEffect(() => {
    if (!loaded) return;
    writing.settle(jid, jids);
    // Two addresses that joined or separated can change the name on the header.
    people.reread(jid);
  }, [writing, people, loaded, jid, jids]);
  useEffect(() => {
    if (loaded) writing.listed(jids, messages, keyOf);
  }, [writing, loaded, jids, messages, outgoing, keyOf]);
  // The runtime has it, and the next look at the journal can be a second away.
  const arrived = outgoing.some(({ messageId }) => messageId !== null);
  useEffect(() => {
    if (arrived && connected) history.refresh();
  }, [history, arrived, connected]);
  const selectorOf = (message: Message) =>
    quotable(message, { account: id, jids, movedOn: people.movedOn });
  const onReply = useCallback(
    (message: Message) => {
      writing.quote(jid, message);
      box.current?.focus();
    },
    [writing, jid, box],
  );
  const scroller = useRef<Scroller>(null);
  const onSend = () => {
    // Until it is read, nobody knows whether the draft is still for this address.
    if (loaded && writing.send(jid, connected && !!account.online, selectorOf))
      scroller.current?.toEnd();
  };

  const uncertain = new Set(
    outgoing.flatMap(({ key, state }) => (state === 'uncertain' ? [key] : [])),
  );
  const authorOf = ({ fromMe, participant, jid }: Message) =>
    fromMe
      ? { name: 'Você', tone: null }
      : {
          name: people.name(participant ?? jid),
          tone: hue(participant ?? jid),
        };
  const group = jid.endsWith('@g.us');
  const row = (item: Item) => {
    const { message } = item;
    const quoted = message?.quote?.participant ?? null;
    const own = quoted !== null && people.isSelf(quoted);
    return (
      <Row
        key={item.key}
        id={item.key}
        message={message}
        day={item.day}
        joined={item.joined}
        sender={message ? senderOf(message) : 'other'}
        author={
          group && message?.participant && !message.fromMe && !item.joined
            ? people.name(message.participant)
            : null
        }
        quoted={
          !message?.quote
            ? null
            : own
              ? 'Você'
              : quoted
                ? people.name(quoted)
                : 'Mensagem'
        }
        quotedTone={quoted && !own ? hue(quoted) : null}
        target={item.key === view.target?.key}
        onLanded={history.landed}
        unconfirmed={uncertain.has(item.key)}
        onReply={message && selectorOf(message) ? onReply : null}
      />
    );
  };
  const onRows = useCallback(
    (shown: readonly Item[]) => {
      const wanted = [jid];
      for (const { message } of shown) {
        if (group && message?.participant && !message.fromMe)
          wanted.push(message.participant);
        if (message?.quote?.participant) wanted.push(message.quote.participant);
      }
      people.want(wanted);
    },
    [people, jid, group],
  );
  useLayoutEffect(() => people.want([jid]), [people, jid]);

  const title =
    view.loaded && people.answered(jid)
      ? people.name(jid, view.chat?.name)
      : listed;
  const phone = isPerson(jid) ? people.phone(jid) : null;
  const detail = people.conflict(jid)
    ? 'número em conflito'
    : phone !== title
      ? phone
      : null;
  const delay = late(account);
  const strip =
    delay ??
    (view.reading === 'message'
      ? 'Procurando a mensagem na conversa…'
      : view.notice);
  return (
    <section className="conversation" aria-label={title}>
      <header>
        <h2 className={title === unnamed(jid) ? 'unnamed' : undefined}>
          <bdi>{title}</bdi>
        </h2>
        {detail && <span className="detail">{detail}</span>}
        {view.chat?.archived && <span className="detail">arquivada</span>}
        {view.loaded && !people.agentsKnown && (
          <span className="detail">
            ainda não se sabe quais mensagens são de agentes
          </span>
        )}
      </header>
      {strip && (
        <div className="strip" role="status">
          <span>{strip}</span>
          {delay && account.command && <code>{account.command}</code>}
          {strip === view.notice && (
            <button type="button" onClick={history.dismiss}>
              Fechar
            </button>
          )}
        </div>
      )}
      {connected && view.problem && (
        <div className="strip" role="alert">
          <span>{view.problem}</span>
          <button type="button" onClick={history.refresh}>
            Tentar de novo
          </button>
        </div>
      )}
      {view.loaded ? (
        <MediaScene
          account={id}
          history={history}
          connected={connected}
          shown={shown}
        >
          <Scroller
            ref={scroller}
            items={items}
            target={view.target}
            hasOlder={view.hasOlder}
            top={
              <p className="top">
                {view.hasOlder
                  ? connected &&
                    !view.problem &&
                    'Carregando mensagens mais antigas…'
                  : items.length
                    ? 'Não há mensagens mais antigas guardadas.'
                    : 'Nenhuma mensagem guardada nesta conversa.'}
              </p>
            }
            row={row}
            onOlder={history.older}
            place={history.place}
            onPlace={history.keep}
            onRows={onRows}
          />
        </MediaScene>
      ) : (
        <p className="top">
          {connected && !view.problem && 'Carregando as mensagens…'}
        </p>
      )}
      <Composer
        writing={writing}
        jid={jid}
        box={box}
        authorOf={authorOf}
        onSend={onSend}
      />
    </section>
  );
}

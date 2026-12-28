import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import type { AccountView } from '../accounts.ts';
import { call, onChanged } from '../bridge.ts';
import { History } from './history.ts';
import { itemsOf } from './message.ts';
import type { Item, Message, Sender } from './message.ts';
import { People, isPerson, unnamed } from './people.ts';
import { Row, toneOf } from './Row.tsx';
import { Scroller } from './Scroller.tsx';
import './conversation.css';

/** One per account, never shared between them. */
const everyone = new Map<string, People>();
function peopleOf(account: string): People {
  const people = everyone.get(account) ?? new People(call, account);
  everyone.set(account, people);
  return people;
}

type Props = {
  account: AccountView;
  jid: string;
  /** The message to open at, or null for the newest. */
  messageId: string | null;
  /** Changes when the same message is chosen again. */
  turn?: number;
};

/** One chat, read only: opening it marks nothing read and sends nothing. */
export function Conversation({ account, jid, messageId, turn = 0 }: Props) {
  const id = account.account;
  const create = () => new History(call, peopleOf(id), id, jid);
  const [history, setHistory] = useState(create);
  // Another chat is another history: what the last one loaded is let go.
  const current = history.covers(id, jid) ? history : create();
  if (current !== history) setHistory(current);
  return (
    <Open
      key={`${id} ${current.jid}`}
      account={account}
      history={current}
      messageId={messageId}
      turn={turn}
    />
  );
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
  history,
  messageId,
  turn,
}: Omit<Props, 'jid'> & { history: History; turn: number }) {
  const id = account.account;
  const { jid } = history;
  const people = peopleOf(id);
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
    if (messageId !== null) history.seek(messageId);
  }, [history, messageId, turn]);

  // Not only `people`: its answers change with each version.
  const senderOf = useCallback(
    (message: Message): Sender =>
      !message.fromMe ? 'other' : people.isAgent(message) ? 'agent' : 'own',
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [people, version],
  );
  const items = useMemo(
    () => itemsOf(view.messages, senderOf, new Date()),
    [view.messages, senderOf],
  );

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
        quotedTone={quoted && !own ? toneOf(quoted) : null}
        target={item.key === view.target}
        onLanded={history.landed}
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
    group && !view.loaded ? unnamed.reading : people.name(jid, view.chat?.name);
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
        <h2
          className={
            Object.values(unnamed).includes(title) ? 'unnamed' : undefined
          }
        >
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
        <Scroller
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
          onPlace={history.place}
          onRows={onRows}
        />
      ) : (
        <p className="top">
          {connected && !view.problem && 'Carregando as mensagens…'}
        </p>
      )}
    </section>
  );
}

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent } from 'react';
import type { AccountView } from '../accounts.ts';
import { copyText } from '../actions/copy.ts';
import type { Doing } from '../actions/doing.ts';
import { Floating } from '../actions/Floating.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { call } from '../bridge.ts';
import type { People } from '../conversation/people.ts';
import { record } from '../json.ts';
import { Avatar } from '../list/Avatar.tsx';
import { Icon } from '../list/icons.tsx';
import { text } from '../list/rows.ts';
import { unnamed } from '../list/text.ts';
import { chatWith, newChat, numberOf, someoneOf } from './someone.ts';
import type { Someone } from './someone.ts';
import './contact.css';

const offline = 'Sem conexão com o WhatsApp.';

/** Why the number could not be asked for. The bridge has words for its own failures. */
function whyNot(error: unknown): string {
  const failure = record(error);
  const code = text(failure?.code);
  if (code === 'PRECONDITION_FAILED') return offline;
  if (code === 'INVALID_ARGUMENT') return 'Atualize o runtime desta conta.';
  return (code && text(failure?.message)) || 'Não deu para abrir a conversa.';
}

/** The way to a chat with someone: one that is there, or a new one. */
function useChat(
  someone: Someone,
  account: AccountView,
  onChat: (jid: string) => void,
) {
  const { account: id, status } = account;
  const online = status === 'connected' && !!account.online;
  const [place, setPlace] = useState<{ jid: string | null } | 'failed' | null>(
    null,
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  /** Closed meanwhile, an answer opens nothing. */
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const named = someone.addresses.join(' ');
  useEffect(() => {
    let wanted = true;
    chatWith(call, id, named.split(' ')).then(
      (jid) => wanted && setPlace({ jid }),
      () => wanted && setPlace((known) => known ?? 'failed'),
    );
    return () => {
      wanted = false;
    };
  }, [id, named, status]);
  const known = typeof place === 'object' ? place?.jid : null;
  const number = numberOf(someone);
  /** The only place where WhatsApp is asked about a number: once, for a click. */
  const find = async (): Promise<string | null> => {
    const there = known ?? (await chatWith(call, id, named.split(' ')));
    if (there || !number || !here.current) return there;
    if (!online) throw { code: 'PRECONDITION_FAILED' };
    return newChat(call, id, number);
  };
  const open = async () => {
    if (asking) return;
    setAsking(true);
    setProblem(null);
    try {
      const jid = await find();
      if (!here.current) return;
      if (jid) return onChat(jid);
      setProblem('O WhatsApp não confirmou este número.');
    } catch (error) {
      setProblem(whyNot(error));
    }
    setAsking(false);
  };
  return {
    open: known || number ? () => void open() : null,
    asking,
    problem:
      problem ??
      (place === 'failed' && !number
        ? 'Não foi possível saber se há conversa com este contato.'
        : null),
  };
}

/** Who someone is, and what can be done from there: in the card of a message and in the panel. */
export function Contact({
  someone,
  account,
  doing,
  onChat,
  onMore,
}: {
  someone: Someone;
  account: AccountView;
  doing: Doing;
  onChat: (jid: string) => void;
  /** To all that is known of them. Only the card has it, and its other buttons are icons. */
  onMore?: () => void;
}) {
  const { jid, name, title, phone, conflict } = someone;
  const { open, asking, problem } = useChat(someone, account, onChat);
  const small = onMore && 'only-icon';
  return (
    <>
      <div className="card">
        <Avatar account={account.account} jid={jid} name={name} />
        <h3
          className={title === unnamed(jid) ? 'unnamed' : undefined}
          dir="auto"
        >
          {title}
        </h3>
        {conflict ? (
          <p>Número em conflito: há provas diferentes sobre quem é.</p>
        ) : (
          phone !== title && <p>{phone ?? 'Número desconhecido'}</p>
        )}
        {problem && <p role="status">{problem}</p>}
      </div>
      <div className="acts">
        {open && (
          <button
            type="button"
            className={onMore && 'go'}
            aria-busy={asking}
            onClick={open}
          >
            <Icon name="chat" /> Conversar
          </button>
        )}
        {phone && !conflict && (
          <button
            type="button"
            className={small}
            title={onMore && 'Copiar número'}
            onClick={() => void copyText(phone, doing)}
          >
            <Icon name="copy" /> {!onMore && 'Copiar número'}
          </button>
        )}
        {onMore && (
          <button
            type="button"
            className={small}
            title="Dados do contato"
            onClick={onMore}
          >
            <Icon name="person" />
          </button>
        )}
      </div>
    </>
  );
}

const steps: Record<string, number> = {
  ArrowDown: 1,
  ArrowRight: 1,
  ArrowUp: -1,
  ArrowLeft: -1,
};

/** The card of who wrote a message, beside their name or picture. */
export function ContactCard({
  jid,
  at,
  people,
  onClose,
  ...props
}: {
  jid: string;
  at: MenuPlace;
  account: AccountView;
  people: People;
  doing: Doing;
  onChat: (jid: string) => void;
  onMore: () => void;
  onClose: () => void;
}) {
  useSyncExternalStore(people.subscribe, people.snapshot);
  useEffect(() => people.want([jid]), [people, jid]);
  const someone = someoneOf(people, jid);
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const by =
      event.key === 'Tab' ? (event.shiftKey ? -1 : 1) : steps[event.key];
    if (!by) return;
    event.preventDefault();
    const buttons = [...event.currentTarget.querySelectorAll('button')];
    const now = buttons.findIndex((one) => one === document.activeElement);
    const next = now < 0 && by < 0 ? -1 : (now + by) % buttons.length;
    buttons.at(next)?.focus();
  };
  return (
    <Floating
      role="dialog"
      label={someone.title}
      className="contact"
      at={at}
      hearsTab
      onClose={onClose}
      onKey={onKey}
    >
      <Contact {...props} someone={someone} />
    </Floating>
  );
}

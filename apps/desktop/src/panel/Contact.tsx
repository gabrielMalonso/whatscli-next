import { useEffect, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent } from 'react';
import type { AccountView } from '../accounts.ts';
import { copyText } from '../actions/copy.ts';
import type { Doing } from '../actions/doing.ts';
import { Floating } from '../actions/Floating.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { call } from '../bridge.ts';
import type { People } from '../conversation/people.ts';
import { Icon } from '../list/icons.tsx';
import type { Savable } from '../saving/SavingContact.tsx';
import { useOpening } from './opening.ts';
import {
  calledBy,
  chatWith,
  numberOf,
  savingOf,
  someoneOf,
} from './someone.ts';
import type { Someone } from './someone.ts';
import { Who } from './Who.tsx';
import type { SavingOf } from './Who.tsx';
import './contact.css';

/** The way to a chat with someone: one that is there, or a new one. */
function useChat(
  someone: Someone,
  account: AccountView,
  onChat: (jid: string) => void,
) {
  const { account: id, status } = account;
  const [place, setPlace] = useState<{ jid: string | null } | 'failed' | null>(
    null,
  );
  const { open, asking, problem } = useOpening(account, onChat);
  const { addresses } = someone;
  const named = addresses.join(' ');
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
  const known = typeof place === 'object' ? (place?.jid ?? null) : null;
  const number = numberOf(someone);
  return {
    open:
      known || number ? () => void open({ known, addresses, number }) : null,
    asking: asking !== null,
    problem:
      problem?.why ??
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
  saving,
  onChat,
  onMore,
}: {
  someone: Someone;
  account: AccountView;
  doing: Doing;
  saving: SavingOf | null;
  onChat: (jid: string) => void;
  /** To all that is known of them. Only the card has it, with its buttons in one line. */
  onMore?: () => void;
}) {
  const { phone, conflict } = someone;
  const { open, asking, problem } = useChat(someone, account, onChat);
  return (
    <>
      <Who
        someone={someone}
        account={account.account}
        copying={!onMore && doing}
        saving={onMore ? null : saving}
      >
        {problem && <p role="status">{problem}</p>}
      </Who>
      {(open || onMore) && (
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
          {onMore && phone && !conflict && (
            <button
              type="button"
              className="only-icon"
              title="Copiar número"
              onClick={() => void copyText(phone, doing)}
            >
              <Icon name="copy" />
            </button>
          )}
          {onMore && saving && !saving.saved && (
            <button
              type="button"
              className="only-icon"
              title="Salvar contato"
              onClick={saving.open}
            >
              <Icon name="newPerson" />
            </button>
          )}
          {onMore && (
            <button
              type="button"
              className="only-icon"
              title="Dados do contato"
              onClick={onMore}
            >
              <Icon name="person" />
            </button>
          )}
        </div>
      )}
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
  called = null,
  at,
  people,
  onSave,
  onClose,
  ...props
}: {
  jid: string;
  /** What who shared the contact calls them, for when this account has no name. */
  called?: string | null | undefined;
  at: MenuPlace;
  account: AccountView;
  people: People;
  doing: Doing;
  onChat: (jid: string) => void;
  onMore: () => void;
  onSave: (person: Savable) => void;
  onClose: () => void;
}) {
  useSyncExternalStore(people.subscribe, people.snapshot);
  useEffect(() => people.want([jid]), [people, jid]);
  const known = someoneOf(people, jid);
  const someone = calledBy(known, called);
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
      <Contact
        {...props}
        someone={someone}
        saving={savingOf(people, known, onSave, called)}
      />
    </Floating>
  );
}

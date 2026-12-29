import { useState } from 'react';
import type { AccountView } from '../accounts.ts';
import { Floating, scrollWith } from '../actions/Floating.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import type { History } from '../conversation/history.ts';
import { clock, dayLabel, whenLabel } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { isPerson } from '../conversation/people.ts';
import type { People } from '../conversation/people.ts';
import { Icon } from '../list/icons.tsx';
import { momentsOf } from './moments.ts';
import { Seen, Unseen } from './Seen.tsx';
import './about.css';

/** Drawn at once, so a large group does not hold the other names of the account. */
const page = 50;

/** The card of an own message, over its bubble: what became of it. */
export function AboutCard({
  message,
  at,
  account,
  people,
  history,
  onClose,
}: {
  message: Message;
  at: MenuPlace;
  account: AccountView;
  people: People;
  history: History;
  onClose: () => void;
}) {
  const [count, setCount] = useState(page);
  const { status, jid } = message;
  /** One that did not leave, or is on its way, reached nobody in a group either. */
  const here = status !== null && status <= 1;
  return (
    <Floating
      role="dialog"
      label="Dados da mensagem"
      className="fate"
      at={at}
      onClose={onClose}
      onKey={(event) =>
        scrollWith(event, event.currentTarget.firstElementChild!)
      }
    >
      <div
        className="lines"
        onScroll={({
          currentTarget: { scrollHeight, scrollTop, clientHeight },
        }) => {
          if (scrollHeight - scrollTop < 2 * clientHeight)
            setCount((before) => before + page);
        }}
      >
        {here || isPerson(jid) ? (
          <Moments message={message} readReceipts={account.readReceipts} />
        ) : (
          <Seen
            account={account}
            history={history}
            people={people}
            message={message}
            count={count}
          />
        )}
      </div>
    </Floating>
  );
}

/** In a direct chat: read, delivered and sent, each with its hour. */
function Moments({
  message,
  readReceipts,
}: {
  message: Message;
  readReceipts: boolean | null;
}) {
  const now = new Date();
  const day = (at: number) => dayLabel(new Date(at), now);
  // Over the message.
  const first = message.timestamp && day(message.timestamp * 1000);
  return (
    <ul>
      {momentsOf(message, readReceipts)
        .reverse()
        .map(({ name, icon, tone, at, known }) => (
          <li key={name} className={known ? 'line' : 'line unknown'}>
            <Icon name={icon} tone={tone} />
            <span>{name}</span>
            {at === null ? (
              <Unseen />
            ) : (
              <>
                {day(at) !== first && <small>{day(at)}</small>}
                <time title={whenLabel(at, now)}>{clock(at / 1000)}</time>
              </>
            )}
          </li>
        ))}
    </ul>
  );
}

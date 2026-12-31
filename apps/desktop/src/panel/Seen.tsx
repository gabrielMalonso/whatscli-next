import { useEffect, useState, useSyncExternalStore } from 'react';
import type { AccountView } from '../accounts.ts';
import { call } from '../bridge.ts';
import type { History } from '../conversation/history.ts';
import type { Message } from '../conversation/message.ts';
import type { People } from '../conversation/people.ts';
import { Avatar } from '../list/Avatar.tsx';
import { Icon } from '../list/icons.tsx';
import { unnamed } from '../list/text.ts';
import { useGroup } from './Group.tsx';
import type { Member } from './group.ts';
import { Receivers, receiverOf, seenBy } from './seen.ts';
import type { Seen as Person } from './seen.ts';

type About = {
  account: AccountView;
  history: History;
  people: People;
  message: Message;
};

/** Empty while nobody said, and where the runtime does not. */
function useSeen({ account, history, message }: About): readonly Person[] {
  const { jid, id, key, receipts } = message;
  const { delivered, read } = receipts ?? {};
  const connected = account.status === 'connected';
  const { messages } = useSyncExternalStore(
    history.subscribe,
    history.snapshot,
  );
  const placeIn = (list: typeof messages) =>
    list.findIndex((other) => other.key === key);
  const index = placeIn(messages);
  const [receivers] = useState(
    () =>
      new Receivers(async () => {
        const now = placeIn(history.snapshot().messages);
        return now < 0
          ? null
          : seenBy(
              history.past?.around(message) ?? call,
              account.account,
              { jid, id },
              now,
            );
      }),
  );
  useEffect(() => receivers.stop, [receivers]);
  useEffect(() => {
    if (delivered) receivers.refresh();
  }, [receivers, delivered, read]);
  useEffect(() => {
    if (connected) receivers.retry();
  }, [receivers, connected, index]);
  const seen = useSyncExternalStore(receivers.subscribe, receivers.snapshot);
  return receipts ? seen : [];
}

/** What this account did not see. It can have happened. */
export const Unseen = () => (
  <b role="img" aria-label="não se sabe">
    ?
  </b>
);

/** How many, and who, where that is known. */
function Names({
  title,
  label,
  tone = '',
  total,
  seen,
  people,
  members,
}: {
  title: string;
  label: string;
  tone?: 'read' | '';
  total: number;
  seen: readonly Person[];
  people: People;
  members: readonly Member[] | null;
}) {
  return (
    <>
      <h4 className={total ? 'line' : 'line unknown'}>
        <Icon name="delivered" tone={tone} />
        <span>{title}</span> {total ? <b>{total}</b> : <Unseen />}
      </h4>
      {seen.length > 0 && (
        <ul className="reactors" aria-label={`${label} ${total}`}>
          {seen.map(({ jid }) => {
            const { name, title } = receiverOf(people, members, jid);
            return (
              <li key={jid}>
                <Avatar account={people.account} jid={jid} name={name} />
                <span>
                  <bdi
                    title={title}
                    className={title === unnamed(jid) ? 'unnamed' : undefined}
                  >
                    {title}
                  </bdi>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/** In a group: how many saw an own message, and who. The ticks would say that everyone did. */
export function Seen({ count, ...about }: About & { count: number }) {
  const seen = useSeen(about);
  const { account, people, message } = about;
  const { receipts } = message;
  useSyncExternalStore(people.subscribe, people.snapshot);
  // WhatsApp is asked who they are only when there is someone that the account does not know.
  const { group } = useGroup(
    account,
    message.jid,
    seen.some(({ jid }) => people.name(jid) === unnamed(jid)),
  );
  const names = { people, members: group?.members ?? null };
  const readers = seen.filter(({ read }) => read);
  const others = seen.filter(({ read }) => !read);
  const shown = [...readers, ...others].slice(0, count);
  const wanted = shown.map(({ jid }) => jid).join(' ');
  useEffect(() => {
    if (wanted) people.want(wanted.split(' '));
  }, [people, wanted]);
  return (
    <>
      <Names
        title="Lida"
        label="Lida por"
        tone="read"
        total={seen.length ? readers.length : (receipts?.read ?? 0)}
        seen={shown.filter(({ read }) => read)}
        {...names}
      />
      {/* As in WhatsApp Web, who read it is not named again. */}
      {(!seen.length || others.length > 0) && (
        <Names
          title={seen.length ? 'Só entregue' : 'Entregue'}
          label="Só entregue a"
          total={seen.length ? others.length : (receipts?.delivered ?? 0)}
          seen={shown.filter(({ read }) => !read)}
          {...names}
        />
      )}
    </>
  );
}

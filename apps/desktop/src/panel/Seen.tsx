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
        return now < 0 ? null : seenBy(call, account.account, { jid, id }, now);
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

/** Shown at once, so a large group does not hold the other names of the account. */
const page = 50;

function Names({
  label,
  seen,
  people,
  members,
}: {
  label: string;
  seen: readonly Person[];
  people: People;
  members: readonly Member[] | null;
}) {
  useSyncExternalStore(people.subscribe, people.snapshot);
  const [count, setCount] = useState(page);
  const shown = seen.slice(0, count);
  const wanted = shown.map(({ jid }) => jid).join(' ');
  useEffect(() => {
    if (wanted) people.want(wanted.split(' '));
  }, [people, wanted]);
  if (!seen.length) return null;
  return (
    <>
      <ul aria-label={label}>
        {shown.map(({ jid }) => {
          const { name, title } = receiverOf(people, members, jid);
          return (
            <li key={jid}>
              <span className="hit">
                <Avatar account={people.account} jid={jid} name={name} />
                <span className="who">
                  <bdi
                    title={title}
                    className={title === unnamed(jid) ? 'unnamed' : undefined}
                  >
                    {title}
                  </bdi>
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      {seen.length > count && (
        <button type="button" onClick={() => setCount(count + page)}>
          Mostrar mais
        </button>
      )}
    </>
  );
}

/** In a group: how many saw an own message, and who. The ticks would say that everyone did. */
export function Seen(about: About) {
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
  const read = `Lida por ${seen.length ? readers.length : receipts?.read}`;
  // As in WhatsApp Web, who read it is not named again.
  const arrived = readers.length
    ? `Entregue a mais ${others.length}`
    : `Entregue a ${others.length || receipts?.delivered}`;
  return (
    <>
      <div className="about members seen">
        {receipts ? (
          <>
            <h4>
              <Icon name="delivered" tone="read" /> {read}
            </h4>
            <Names label={read} seen={readers} {...names} />
            {(!seen.length || others.length > 0) && (
              <h4>
                <Icon name="delivered" /> {arrived}
              </h4>
            )}
            <Names label={arrived} seen={others} {...names} />
          </>
        ) : (
          <p>Ainda não se viu ninguém receber.</p>
        )}
      </div>
      <p className="hint">
        Conta só quem esta conta viu receber ou ler. O grupo pode ter mais
        gente, e mensagens antigas podem não ter esse registro.
      </p>
    </>
  );
}

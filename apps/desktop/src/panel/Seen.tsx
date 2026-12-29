import { useEffect, useState } from 'react';
import { call } from '../bridge.ts';
import type { History } from '../conversation/history.ts';
import type { Message } from '../conversation/message.ts';
import type { People } from '../conversation/people.ts';
import { Avatar } from '../list/Avatar.tsx';
import { Icon } from '../list/icons.tsx';
import { unnamed } from '../list/text.ts';
import { seenBy } from './seen.ts';

type About = {
  account: string;
  history: History;
  people: People;
  message: Message;
};

/** Null while nobody said, and where the runtime does not. */
function useSeen({ account, history, people, message }: About) {
  const [seen, setSeen] = useState<Awaited<ReturnType<typeof seenBy>>>(null);
  const { jid, id, key, receipts } = message;
  const { delivered, read } = receipts ?? {};
  useEffect(() => {
    if (!delivered) return;
    const { messages } = history.snapshot();
    const index = messages.findIndex((other) => other.key === key);
    let wanted = true;
    void (async () => {
      const answer =
        index < 0
          ? null
          : await seenBy(call, account, { jid, id }, index).catch(() => null);
      if (!wanted) return;
      setSeen(answer);
      people.want((answer ?? []).map((person) => person.jid));
    })();
    return () => {
      wanted = false;
    };
  }, [account, history, people, jid, id, key, delivered, read]);
  return receipts && seen;
}

/** In a group: how many saw an own message, and who. The ticks would say that everyone did. */
export function Seen(about: About) {
  const seen = useSeen(about);
  const { people, message } = about;
  const { receipts } = message;
  const readers = seen?.filter(({ read }) => read);
  const others = seen?.filter(({ read }) => !read);
  const names = (label: string, list: typeof seen = null) =>
    !!list?.length && (
      <ul aria-label={label}>
        {list.map(({ jid }) => {
          const name = people.name(jid);
          return (
            <li key={jid}>
              <span className="hit">
                <Avatar jid={jid} name={people.known(jid)} />
                <span className="who">
                  <bdi
                    title={name}
                    className={name === unnamed(jid) ? 'unnamed' : undefined}
                  >
                    {name}
                  </bdi>
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    );
  const read = `Lida por ${readers?.length ?? receipts?.read}`;
  // As in WhatsApp Web, who read it is not named again.
  const arrived =
    others && readers?.length
      ? `Entregue a mais ${others.length}`
      : `Entregue a ${others?.length ?? receipts?.delivered}`;
  return (
    <>
      <div className="about members seen">
        {receipts ? (
          <>
            <h4>
              <Icon name="delivered" tone="read" /> {read}
            </h4>
            {names(read, readers)}
            {others?.length !== 0 && (
              <h4>
                <Icon name="delivered" /> {arrived}
              </h4>
            )}
            {names(arrived, others)}
          </>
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

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { AccountView } from '../accounts.ts';
import { call } from '../bridge.ts';
import { parseInline } from '../conversation/format.ts';
import { inline } from '../conversation/Text.tsx';
import { Avatar } from '../list/Avatar.tsx';
import { Icon } from '../list/icons.tsx';
import { matching } from '../list/matching.ts';
import { unnamed } from '../list/text.ts';
import { Hint } from './Frame.tsx';
import { readGroup } from './group.ts';
import type { Group, Member } from './group.ts';

const membersName = (count: number): string =>
  `${count} ${count === 1 ? 'membro' : 'membros'}`;

type Asked = {
  /** What WhatsApp said last, also after the connection is gone. */
  group: Group | null;
  failed: boolean;
  online: boolean;
  again: () => void;
};

/** The runtime asks WhatsApp each time, so without a connection nobody knows. */
export function useGroup(
  account: AccountView,
  jid: string,
  needed = true,
): Asked {
  const id = account.account;
  const online = account.status === 'connected' && !!account.online;
  const [turn, setTurn] = useState(0);
  const [group, setGroup] = useState<Group | null>(null);
  const [failed, setFailed] = useState(false);
  const asks = needed && online && jid.endsWith('@g.us');
  useEffect(() => {
    if (!asks) return;
    let wanted = true;
    void (async () => {
      const answer = await call(id, { command: 'group', jid, members: true })
        .then(readGroup)
        .catch(() => null);
      if (!wanted) return;
      setFailed(!answer);
      // What was known before may no longer be so.
      setGroup(answer);
    })();
    return () => {
      wanted = false;
    };
  }, [id, jid, asks, turn]);
  return {
    group,
    failed,
    online,
    again: () => {
      setFailed(false);
      setTurn(turn + 1);
    },
  };
}

/** Under the name of the group. */
export function GroupLine({ group, failed, online, again }: Asked) {
  if (group) return <p>Grupo · {membersName(group.count)}</p>;
  if (!online)
    return <p>Grupo. Sem conexão, não se sabe quantos membros tem.</p>;
  if (!failed) return <p>Grupo</p>;
  return (
    <p>
      Grupo. Não foi possível saber quantos membros tem.{' '}
      <button type="button" onClick={again}>
        Tentar de novo
      </button>
    </p>
  );
}

/** Nobody is mentioned in a description. */
const plain = (text: string) => [{ text, mention: false }];

export function Description({ text }: { text: string }) {
  return (
    <div className="about description">
      <h4>Descrição</h4>
      <p dir="auto">{inline(parseInline(text), plain)}</p>
    </div>
  );
}

/** More than fit at a glance, so there is a search. */
const many = 10;

export function Members({
  account,
  members,
  query,
  last,
  onQuery,
  onChoose,
}: {
  account: string;
  members: readonly Member[];
  query: string;
  /** The one that was open. */
  last: Member | null;
  onQuery: (query: string) => void;
  onChoose: (member: Member) => void;
}) {
  const heading = membersName(members.length);
  const found = query.trim() ? matching(members, query.trim()) : members;
  // It stays while someone can be typing in it, whoever left the group.
  const [searchable, setSearchable] = useState(!!query);
  if (!searchable && members.length > many) setSearchable(true);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current!;
    return () => {
      // The keyboard stays in the panel: what is typed next is not for the chat.
      if (element.contains(document.activeElement))
        element.closest('.panel')!.querySelector('button')!.focus();
    };
  }, []);
  return (
    <div ref={box} className="about members">
      <h4>{heading}</h4>
      {searchable && (
        <div className="search">
          <Icon name="search" />
          <input
            type="text"
            role="searchbox"
            aria-label="Pesquisar membros"
            placeholder="Pesquisar"
            autoComplete="off"
            spellCheck={false}
            value={query}
            onChange={(event) => onQuery(event.target.value)}
          />
        </div>
      )}
      <ul aria-label={heading}>
        {found.map((member) => {
          const { jid, name, title, phone, admin } = member;
          return (
            <li key={jid || members.indexOf(member)}>
              <button
                type="button"
                className="hit"
                data-last={
                  (jid ? jid === last?.jid : member === last) || undefined
                }
                onClick={() => onChoose(member)}
              >
                <Avatar account={account} jid={jid} name={name} />
                <span className="who">
                  <bdi
                    title={title}
                    className={title === unnamed(jid) ? 'unnamed' : undefined}
                  >
                    {title}
                  </bdi>
                  {/* A name that the person chose can be anyone's. */}
                  {title.startsWith('~') && phone && <small>{phone}</small>}
                </span>
                {admin && <small>Admin do grupo</small>}
              </button>
            </li>
          );
        })}
      </ul>
      <Hint>{!found.length && `Nada para “${query.trim()}”`}</Hint>
    </div>
  );
}

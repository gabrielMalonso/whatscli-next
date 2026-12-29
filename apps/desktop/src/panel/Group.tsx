import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import type { Named } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import { call } from '../bridge.ts';
import { parseInline } from '../conversation/format.ts';
import { inline } from '../conversation/Text.tsx';
import { Avatar } from '../list/Avatar.tsx';
import { Icon } from '../list/icons.tsx';
import { matching } from '../list/matching.ts';
import { unnamed } from '../list/text.ts';
import { Frame, Hint } from './Frame.tsx';
import { readGroup } from './group.ts';
import type { Group, Member } from './group.ts';
import { Said } from './Who.tsx';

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

/** Under the name of the group: how many are in it, or why nobody knows. */
export function GroupLine({ group, failed, online, again }: Asked) {
  if (group) return <p>{membersName(group.count)}</p>;
  if (!online) return <p>Sem conexão, não se sabe quem está nele</p>;
  if (!failed) return <p>Grupo</p>;
  return (
    <p>
      Não deu para saber quem está nele{' '}
      <button type="button" onClick={again}>
        Tentar de novo
      </button>
    </p>
  );
}

/** Nobody is mentioned in a description. */
const plain = (text: string) => [{ text, mention: false }];

export const Description = ({ text }: { text: string }) => (
  <Said name="Descrição">{inline(parseInline(text), plain)}</Said>
);

/** As many as fit in one line of the card. */
const faces = 8;

/** Some of who is in the group. It leads to all of them. */
export function Faces({
  account,
  members,
  onOpen,
}: {
  account: string;
  members: readonly Member[];
  onOpen: () => void;
}) {
  // One place is for how many the others are.
  const shown = members.slice(0, members.length > faces ? faces - 1 : faces);
  const others = members.length - shown.length;
  return (
    <button type="button" className="box people" onClick={onOpen}>
      <span className="faces" aria-hidden="true">
        {shown.map((member) => (
          <Avatar
            key={member.jid || members.indexOf(member)}
            account={account}
            jid={member.jid}
            name={member.name}
          />
        ))}
        {others > 0 && <span className="avatar">+{others}</span>}
      </span>
      <span className="foot">
        {membersName(members.length)} <Icon name="forward" />
      </span>
    </button>
  );
}

/** More than fit at a glance, so there is a search. */
const many = 10;

/** Everyone in the group, over its other data. */
export function Members({
  account,
  whose,
  members,
  query,
  last,
  place,
  onQuery,
  onChoose,
  onBack,
  onClose,
}: {
  account: string;
  whose: Named | null;
  members: readonly Member[];
  query: string;
  /** The one that was open. */
  last: Member | null;
  /** How far down it was then. */
  place: RefObject<number>;
  onQuery: (query: string) => void;
  onChoose: (member: Member) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  const heading = membersName(members.length);
  const found = query.trim() ? matching(members, query.trim()) : members;
  // It stays while someone can be typing in it, whoever left the group.
  const [searchable, setSearchable] = useState(!!query);
  if (!searchable && members.length > many) setSearchable(true);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    body.current!.scrollTop = place.current;
    body.current!.querySelector<HTMLElement>('[data-last]')?.focus({
      preventScroll: true,
    });
  }, [place]);
  return (
    <Frame name={heading} whose={whose} onBack={onBack} onClose={onClose}>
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
      <div ref={body} className="body">
        <ul className="members" aria-label={heading}>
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
                  onClick={() => {
                    place.current = body.current!.scrollTop;
                    onChoose(member);
                  }}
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
                  {admin && <small className="admin">Admin</small>}
                </button>
              </li>
            );
          })}
        </ul>
        <Hint icon={!found.length && 'search'}>
          {!found.length && `Nada para “${query.trim()}”`}
        </Hint>
      </div>
    </Frame>
  );
}

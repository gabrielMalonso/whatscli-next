import { Fragment, useEffect, useState } from 'react';
import type { AccountView } from '../accounts.ts';
import { call } from '../bridge.ts';
import { parseInline } from '../conversation/format.ts';
import { inline } from '../conversation/Text.tsx';
import { Avatar } from '../list/Avatar.tsx';
import { unnamed } from '../list/text.ts';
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
export function useGroup(account: AccountView, jid: string): Asked {
  const id = account.account;
  const online = account.status === 'connected' && !!account.online;
  const [turn, setTurn] = useState(0);
  const [group, setGroup] = useState<Group | null>(null);
  const [failed, setFailed] = useState(false);
  const asks = online && jid.endsWith('@g.us');
  useEffect(() => {
    if (!asks) return;
    let wanted = true;
    void (async () => {
      const answer = await call(id, { command: 'group', jid, members: true })
        .then(readGroup)
        .catch(() => null);
      if (!wanted) return;
      setFailed(!answer);
      if (answer) setGroup(answer);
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
    <div className="about said">
      <h4>Descrição</h4>
      <p dir="auto">
        {text.split('\n').map((line, index) => (
          <Fragment key={index}>
            {index > 0 && '\n'}
            {inline(parseInline(line), plain)}
          </Fragment>
        ))}
      </p>
    </div>
  );
}

export function Members({ members }: { members: readonly Member[] }) {
  const name = membersName(members.length);
  return (
    <div className="about members">
      <h4>{name}</h4>
      <ul aria-label={name}>
        {members.map(({ jid, name, title, phone, admin }) => (
          <li key={jid}>
            <Avatar jid={jid} name={name} />
            <span className="who">
              <bdi className={title === unnamed(jid) ? 'unnamed' : undefined}>
                {title}
              </bdi>
              {phone && <small>{phone}</small>}
            </span>
            {admin && <small>Admin do grupo</small>}
          </li>
        ))}
      </ul>
    </div>
  );
}

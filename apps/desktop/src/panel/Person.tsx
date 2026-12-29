import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Named } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import { copyText } from '../actions/copy.ts';
import type { Doing } from '../actions/doing.ts';
import { call } from '../bridge.ts';
import type { People } from '../conversation/people.ts';
import { Avatar } from '../list/Avatar.tsx';
import { Icon } from '../list/icons.tsx';
import { unnamed } from '../list/text.ts';
import { Frame } from './Frame.tsx';
import { chatWith } from './group.ts';
import type { Member } from './group.ts';

/** Who a member of a group is. */
export function Person({
  member,
  account,
  whose,
  people,
  doing,
  onChat,
  onBack,
  onClose,
}: {
  member: Member;
  account: AccountView;
  whose: Named | null;
  people: People;
  doing: Doing;
  onChat: (jid: string) => void;
  onBack: () => void;
  onClose: () => void;
}) {
  useSyncExternalStore(people.subscribe, people.snapshot);
  const { jid, name, title, phone, conflict, addresses } = member;
  const id = account.account;
  /** Where the chat with them is, once known. */
  const [chat, setChat] = useState<{ jid: string | null } | 'failed' | null>(
    null,
  );
  const { status } = account;
  useEffect(() => {
    let wanted = true;
    people.want(addresses);
    chatWith(call, id, addresses).then(
      (jid) => wanted && setChat({ jid }),
      () => wanted && setChat((known) => known ?? 'failed'),
    );
    return () => {
      wanted = false;
    };
  }, [people, id, addresses, status]);
  const place = typeof chat === 'object' ? chat?.jid : null;
  const about = addresses.map((address) => people.about(address)).find(Boolean);
  return (
    <Frame
      name="Dados do contato"
      whose={whose}
      onBack={onBack}
      onClose={onClose}
    >
      <div className="body">
        <div className="card">
          <Avatar account={id} jid={jid} name={name} />
          <h3
            className={title === unnamed(jid) ? 'unnamed' : undefined}
            dir="auto"
          >
            {title}
          </h3>
          {conflict ? (
            <p>Número em conflito: há provas diferentes sobre quem é.</p>
          ) : (
            phone && phone !== title && <p>{phone}</p>
          )}
          {typeof chat === 'object' && chat?.jid === null && (
            <p>Ainda não há conversa com este contato nesta conta.</p>
          )}
          {chat === 'failed' && (
            <p>Não foi possível saber se há conversa com este contato.</p>
          )}
        </div>
        <div className="acts">
          {place && (
            <button type="button" onClick={() => onChat(place)}>
              <Icon name="chat" /> Conversar
            </button>
          )}
          {phone && !conflict && (
            <button type="button" onClick={() => void copyText(phone, doing)}>
              <Icon name="copy" /> Copiar número
            </button>
          )}
        </div>
        {about && (
          <div className="about">
            <h4>Recado</h4>
            <p dir="auto">{about}</p>
          </div>
        )}
      </div>
    </Frame>
  );
}

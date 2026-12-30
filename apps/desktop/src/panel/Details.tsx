import { useLayoutEffect, useRef, useState } from 'react';
import type { Named, Part } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import type { Doing } from '../actions/doing.ts';
import type { History } from '../conversation/history.ts';
import { isPerson } from '../conversation/people.ts';
import type { People } from '../conversation/people.ts';
import { addressPhone, unnamed } from '../list/text.ts';
import { Acts } from './Acts.tsx';
import { Cards } from './Cards.tsx';
import { Frame } from './Frame.tsx';
import { Description, Faces, GroupLine, Members, useGroup } from './Group.tsx';
import type { Savable } from '../saving/SavingContact.tsx';
import type { Member } from './group.ts';
import { Person } from './Person.tsx';
import type { SharedKind } from './shared.ts';
import { Said, Who } from './Who.tsx';
import { savedNow, savingOf, someoneOf } from './someone.ts';
import './details.css';

export const detailsName = (jid: string): string =>
  jid.endsWith('@g.us')
    ? 'Dados do grupo'
    : isPerson(jid)
      ? 'Dados do contato'
      : 'Dados da conversa';

/** Who a chat is with, what can be done to it, and what was sent in it. */
export function Details({
  part,
  account,
  whose,
  people,
  doing,
  jid,
  title,
  history,
  shown,
  onSearch,
  onShared,
  onClose,
  onOpen,
  onChat,
  onSave,
}: {
  part: Part;
  account: AccountView;
  whose: Named | null;
  people: People;
  doing: Doing;
  jid: string;
  title: string;
  history: History;
  shown: boolean;
  onSearch: () => void;
  onShared: (kind: SharedKind) => void;
  onClose: () => void;
  onOpen: (messageId: string) => void;
  onChat: (jid: string) => void;
  onSave: (person: Savable) => void;
}) {
  const asked = useGroup(account, jid);
  const { description } = asked.group ?? {};
  const members = asked.group?.members?.map((one) => savedNow(people, one));
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<Member | null>(null);
  /** What is open over it. */
  const [open, setOpen] = useState<'members' | 'member' | null>(null);
  const place = useRef(0);
  const body = useRef<HTMLDivElement>(null);
  const [back, setBack] = useState(false);
  const page =
    open === 'member' && chosen
      ? 'member'
      : open === 'members' && members
        ? 'members'
        : null;
  useLayoutEffect(() => {
    if (page) return;
    // What was open, or all of it: the keys scroll it, and Tab goes on from there.
    const from = back && body.current!.querySelector<HTMLElement>('.people');
    (from || body.current!).focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Only as it is shown.
  }, [page]);
  if (page === 'member')
    return (
      <Person
        someone={savedNow(people, chosen!)}
        account={account}
        whose={whose}
        people={people}
        doing={doing}
        onSave={onSave}
        onChat={onChat}
        onBack={() => setOpen('members')}
        onClose={onClose}
      />
    );
  if (page === 'members')
    return (
      <Members
        account={account.account}
        whose={whose}
        members={members!}
        query={query}
        last={chosen}
        place={place}
        onQuery={setQuery}
        onChoose={(member) => {
          setChosen(member);
          setOpen('member');
        }}
        onBack={() => {
          setBack(true);
          setOpen(null);
        }}
        onClose={onClose}
      />
    );
  const about = isPerson(jid) ? people.about(jid) : null;
  return (
    <Frame name={detailsName(jid)} whose={whose} onClose={onClose}>
      <div
        ref={body}
        className="body"
        role="group"
        aria-label="Detalhes"
        tabIndex={0}
      >
        <Who
          someone={{
            jid,
            name: title === unnamed(jid) ? null : title,
            title,
            phone:
              people.phone(jid) ??
              addressPhone(jid) ??
              (people.answered(jid) ? null : undefined),
            conflict: people.conflict(jid),
          }}
          account={account.account}
          copying={doing}
          saving={savingOf(people, someoneOf(people, jid), onSave)}
        >
          {jid.endsWith('@g.us') && <GroupLine {...asked} />}
        </Who>
        <Acts part={part} jid={jid} onSearch={onSearch} />
        <div className="boxes">
          {about && <Said name="Recado">{about}</Said>}
          {description && <Description text={description} />}
          {members && (
            <Faces
              account={account.account}
              members={members}
              onOpen={() => {
                // From its beginning, not from where another visit left it.
                place.current = 0;
                setQuery('');
                setChosen(null);
                setOpen('members');
              }}
            />
          )}
          <Cards
            account={account}
            people={people}
            jid={jid}
            title={title}
            history={history}
            shown={shown}
            onKind={onShared}
            onOpen={onOpen}
          />
        </div>
      </div>
    </Frame>
  );
}

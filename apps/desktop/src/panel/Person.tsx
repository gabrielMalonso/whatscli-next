import { useEffect, useSyncExternalStore } from 'react';
import type { Named } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import type { Doing } from '../actions/doing.ts';
import type { People } from '../conversation/people.ts';
import { Contact } from './Contact.tsx';
import { Frame } from './Frame.tsx';
import type { Someone } from './someone.ts';
import { Said } from './Who.tsx';

/** Who someone is: a member of the group, or who wrote a message. */
export function Person({
  someone,
  account,
  whose,
  people,
  doing,
  onChat,
  onBack,
  onClose,
}: {
  someone: Someone;
  account: AccountView;
  whose: Named | null;
  people: People;
  doing: Doing;
  onChat: (jid: string) => void;
  /** To the group it was opened from. */
  onBack?: (() => void) | undefined;
  onClose: () => void;
}) {
  useSyncExternalStore(people.subscribe, people.snapshot);
  const { addresses } = someone;
  const named = addresses.join(' ');
  useEffect(() => people.want(named.split(' ')), [people, named]);
  const about = addresses.map((address) => people.about(address)).find(Boolean);
  return (
    <Frame
      name="Dados do contato"
      whose={whose}
      onBack={onBack}
      onClose={onClose}
    >
      <div className="body">
        <Contact
          someone={someone}
          account={account}
          doing={doing}
          onChat={onChat}
        />
        {about && (
          <div className="boxes">
            <Said name="Recado">{about}</Said>
          </div>
        )}
      </div>
    </Frame>
  );
}

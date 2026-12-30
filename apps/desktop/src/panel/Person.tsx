import { useEffect } from 'react';
import type { Named } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import type { Doing } from '../actions/doing.ts';
import type { People } from '../conversation/people.ts';
import type { Savable } from '../saving/SavingContact.tsx';
import { Contact } from './Contact.tsx';
import { Frame } from './Frame.tsx';
import { savingOf } from './someone.ts';
import type { Someone } from './someone.ts';
import { Said } from './Who.tsx';

/** Who someone is: a member of the group, or who wrote a message. */
export function Person({
  someone,
  account,
  whose,
  people,
  doing,
  onSave,
  onChat,
  onBack,
  onClose,
}: {
  someone: Someone;
  account: AccountView;
  whose: Named | null;
  people: People;
  doing: Doing;
  onSave: (person: Savable) => void;
  onChat: (jid: string) => void;
  /** To the group it was opened from. */
  onBack?: (() => void) | undefined;
  onClose: () => void;
}) {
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
          saving={savingOf(people, someone, onSave)}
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

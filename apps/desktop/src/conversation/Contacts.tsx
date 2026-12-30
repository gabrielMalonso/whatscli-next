import { useContext, useState } from 'react';
import { copyText } from '../actions/copy.ts';
import { Avatar } from '../list/Avatar.tsx';
import { Icon } from '../list/icons.tsx';
import { pictured } from './contacts.ts';
import type { SharedContact } from './contacts.ts';
import { HoldContext } from './Scroller.tsx';
import { LinkContext } from './Text.tsx';
import './contacts.css';

/** Of a message with more, the others wait for a click. */
const most = 3;

function Phone({ phone }: { phone: string }) {
  const doing = useContext(LinkContext)!;
  return (
    <button
      type="button"
      className="phone"
      title="Copiar número"
      onClick={() => void copyText(phone, doing)}
    >
      {phone} <Icon name="copy" />
    </button>
  );
}

/** The contacts that a message brings, with their numbers. */
export function Contacts({
  contacts,
  account,
}: {
  contacts: readonly SharedContact[];
  /** The number of the account, which sees the pictures. */
  account: string;
}) {
  const hold = useContext(HoldContext);
  const [open, setOpen] = useState(false);
  const others = contacts.length - most;
  const shown = open ? contacts : contacts.slice(0, most);
  return (
    <div className="contacts">
      <ul>
        {shown.map(({ name, phones }, index) => (
          <li key={index}>
            <Avatar account={account} jid={pictured(phones[0])} name={name} />
            <div>
              <strong dir="auto">
                <span className="selectable">{name ?? 'Contato sem nome'}</span>
              </strong>
              {phones.map((phone) => (
                <Phone key={phone} phone={phone} />
              ))}
              {!phones.length && <span className="size">Sem número</span>}
            </div>
          </li>
        ))}
      </ul>
      {others > 0 && (
        <button
          type="button"
          className="others"
          aria-expanded={open}
          onClick={(event) => {
            const button = event.currentTarget;
            // What closes is above its button, which stays under the pointer.
            if (open) hold(button);
            else hold(button.closest('.contacts')!, true);
            setOpen(!open);
          }}
        >
          {open ? 'Ver menos' : `Ver mais ${others}`}
        </button>
      )}
    </div>
  );
}

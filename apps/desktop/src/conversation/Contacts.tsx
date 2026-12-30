import { useContext, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { copyText } from '../actions/copy.ts';
import { below, opens } from '../actions/Floating.tsx';
import { Avatar } from '../list/Avatar.tsx';
import { Icon } from '../list/icons.tsx';
import { useOpening } from '../panel/opening.ts';
import { numberOf, someoneOf } from '../panel/someone.ts';
import { pnOf } from './contacts.ts';
import type { SharedContact } from './contacts.ts';
import { HoldContext } from './Scroller.tsx';
import { pressed } from './pressed.ts';
import { LinkContext, PeopleContext, SharingContext } from './Text.tsx';
import './contacts.css';

/** Of a message with more, the others wait for a click. */
const most = 3;

type Opening = ReturnType<typeof useOpening>;

/** A number to copy. */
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

/** The name that this account has for a number, when the card says another. */
function Saved({ phone, name }: { phone: string; name: string | null }) {
  const people = useContext(PeopleContext)!;
  const pn = pnOf(phone);
  const saved = pn && people.saved(pn);
  if (!saved || saved === name) return null;
  return (
    <span className="size saved" dir="auto">
      Salvo como {saved}
    </span>
  );
}

/** "Conversar", which is only an icon. Nothing for a number that cannot begin a chat. */
function Talk({
  phone,
  id,
  alone,
  opening: { open, asking },
}: {
  phone: string;
  /** Of this button, among those of the message. */
  id: string;
  /** There is no other in the message. */
  alone: boolean;
  opening: Opening;
}) {
  const people = useContext(PeopleContext)!;
  const pn = pnOf(phone);
  const number = pn && numberOf({ ...someoneOf(people, pn), phone });
  if (!number) return null;
  return (
    <button
      type="button"
      className="talk only-icon"
      title="Conversar"
      aria-label={alone ? 'Conversar' : `Conversar: ${phone}`}
      aria-busy={asking === id}
      onClick={() => void open({ addresses: [pn], number }, id)}
    >
      <Icon name="chat" />
    </button>
  );
}

/** The contacts that a message brings, with their numbers and the way to a chat with each. */
export function Contacts({
  contacts,
  meta,
}: {
  contacts: readonly SharedContact[];
  /** The hour of the message: at the end of the last line, so that no line is only for it. */
  meta: ReactNode;
}) {
  const hold = useContext(HoldContext);
  const people = useContext(PeopleContext)!;
  const { account, onChat, onPerson } = useContext(SharingContext)!;
  useSyncExternalStore(people.subscribe, people.snapshot);
  const opening = useOpening(account, onChat);
  const [open, setOpen] = useState(false);
  const others = contacts.length - most;
  const shown = open ? contacts : contacts.slice(0, most);
  return (
    <div className="contacts">
      <ul>
        {shown.map(({ name, phones }, index) => {
          const [pn, another] = phones.flatMap((phone) => pnOf(phone) ?? []);
          const title = name ?? 'Contato sem nome';
          const hour = index === shown.length - 1 && meta;
          const picture = (jid: string) => (
            <Avatar account={account.account} jid={jid} name={name} />
          );
          return (
            <li key={index}>
              {pn ? (
                // The name does the same, and is there for Tab.
                <button
                  type="button"
                  className="face"
                  tabIndex={-1}
                  aria-label={`Foto de ${title}`}
                  {...opens('dialog')}
                  onClick={({ currentTarget }) =>
                    onPerson(pn, below(currentTarget), name)
                  }
                >
                  {/* Of two numbers, the picture of one would vouch for the other. */}
                  {picture(another ? '' : pn)}
                </button>
              ) : (
                picture('')
              )}
              <div>
                {pn ? (
                  <div
                    className="person"
                    dir="auto"
                    {...pressed((event) => {
                      // Who came with the keyboard goes back to the name.
                      if (!event.detail) event.stopPropagation();
                      onPerson(pn, below(event.currentTarget), name);
                    })}
                    {...opens('dialog')}
                  >
                    <span className="selectable">{title}</span>
                  </div>
                ) : (
                  <strong dir="auto">
                    <span className="selectable">{title}</span>
                  </strong>
                )}
                {phones.map((phone, at) => {
                  const id = `${index} ${phone}`;
                  return (
                    <div key={phone} className="dial">
                      <Phone phone={phone} />
                      {at === phones.length - 1 && hour}
                      <Saved phone={phone} name={name} />
                      {phones.length > 1 && (
                        <Talk
                          phone={phone}
                          id={id}
                          alone={false}
                          opening={opening}
                        />
                      )}
                      {opening.problem?.key === id && (
                        <p role="status" className="problem">
                          {opening.problem.why}
                        </p>
                      )}
                    </div>
                  );
                })}
                {!phones.length && (
                  <div className="dial">
                    <span className="size">Sem número</span>
                    {hour}
                  </div>
                )}
              </div>
              {/* Of one number, beside all that is said of the contact. */}
              {phones.length === 1 && (
                <Talk
                  phone={phones[0]!}
                  id={`${index} ${phones[0]}`}
                  alone={contacts.length === 1}
                  opening={opening}
                />
              )}
            </li>
          );
        })}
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

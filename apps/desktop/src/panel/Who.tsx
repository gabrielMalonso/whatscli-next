import { useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { copyText } from '../actions/copy.ts';
import type { Doing } from '../actions/doing.ts';
import { isPerson } from '../conversation/people.ts';
import { Avatar } from '../list/Avatar.tsx';
import { IconButton } from '../list/IconButton.tsx';
import { Icon } from '../list/icons.tsx';
import { unnamed } from '../list/text.ts';
import type { Someone } from './someone.ts';

/** Opens the window that saves someone in the contacts, or changes who is there. */
export type SavingOf = { saved: boolean; open: () => void };

/** The picture of a person or a group, the name, and the number. */
export function Who({
  someone: { jid, name, title, phone, conflict },
  account,
  copying,
  saving,
  children,
}: {
  someone: Pick<Someone, 'jid' | 'name' | 'title' | 'conflict'> & {
    /** Undefined while nobody said whether it is known. */
    phone: string | null | undefined;
  };
  account: string;
  /** Copies the number, from beside it. */
  copying?: Doing | false | undefined;
  saving?: SavingOf | null;
  children?: ReactNode;
}) {
  const number = conflict ? null : phone;
  const copy = copying && number && (
    <IconButton
      name="Copiar número"
      icon="copy"
      onClick={() => void copyText(number, copying)}
    />
  );
  const alone = number === title;
  return (
    <div className="card">
      <Avatar account={account} jid={jid} name={name} />
      <h3 className={title === unnamed(jid) ? 'unnamed' : undefined} dir="auto">
        {title}
        {alone && copy}
        {saving?.saved && (
          <IconButton
            name="Editar contato"
            icon="pencil"
            onClick={saving.open}
          />
        )}
      </h3>
      {conflict ? (
        <p>Número em conflito: há provas diferentes sobre quem é.</p>
      ) : (
        !alone &&
        // Of a group or a channel there is none to know.
        (number || (phone === null && (!jid || isPerson(jid)))) && (
          <p>
            {number ?? 'Número desconhecido'}
            {copy}
          </p>
        )
      )}
      {saving && !saving.saved && (
        <button type="button" className="save" onClick={saving.open}>
          <Icon name="newPerson" />
          Salvar contato
        </button>
      )}
      {children}
    </div>
  );
}

/** What a person says of themselves, or a group of itself. A long one opens with a click. */
export function Said({
  name,
  children,
}: {
  name: string;
  children: ReactNode;
}) {
  const words = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    if (open) return;
    const element = words.current!;
    const observer = new ResizeObserver(() =>
      setLong(element.scrollHeight > element.clientHeight + 1),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, children]);
  return (
    <div className="box said-here" role="group" aria-label={name}>
      <p ref={words} className={open ? undefined : 'short'} dir="auto">
        {children}
      </p>
      {long && (
        <button
          type="button"
          className="foot"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? 'Menos' : 'Mais'}
        </button>
      )}
    </div>
  );
}

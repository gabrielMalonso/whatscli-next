import { useEffect, useState, useSyncExternalStore } from 'react';
import { Whose } from '../account.tsx';
import type { Part } from '../account.tsx';
import { Asking } from '../asking/Asking.tsx';
import { call } from '../bridge.ts';
import { formatPhone } from '../list/text.ts';
import { Saving, offline } from './saving.ts';
import './saving.css';

/** Somebody of an account who can be saved, or changed: only by a number that WhatsApp gave. */
export type Savable = {
  /** With `+` and only digits. */
  number: string;
  /** Where the app knows them. */
  addresses: readonly string[];
  /** What they are saved as, or null. */
  name: string | null;
  /** What they call themselves, or who shared them does, or null. */
  profile: string | null;
};

/** Saves a person in the contacts of an account, and of its phone, or changes one of them. */
export function SavingContact({
  person: { number: given, name, profile },
  part,
  onSaved,
  onClose,
}: {
  person: Savable;
  part: Part;
  /** With the address that has them, which can be another one than that of the number here. */
  onSaved: (jid: string) => void;
  onClose: () => void;
}) {
  const { account, color, doing } = part;
  const online = account.status === 'connected' && !!account.online;
  const [saving] = useState(
    () =>
      new Saving(call, doing, {
        account: account.account,
        jid: `${given.slice(1)}@s.whatsapp.net`,
        name,
        profile,
        onSaved,
      }),
  );
  const view = useSyncExternalStore(saving.subscribe, saving.snapshot);
  const { number, firstName, lastName, onPhone, saved, state } = view;
  useEffect(() => {
    saving.show(true);
    return () => saving.show(false);
  }, [saving]);
  useEffect(() => {
    if (online) void saving.read();
  }, [saving, online]);
  const busy = state === 'saving';
  const problem = view.problem ?? (online ? null : offline);
  return (
    <Asking
      title={saved ? 'Editar contato' : 'Salvar contato'}
      cancel={state === 'unsure' ? 'Fechar' : 'Cancelar'}
      busy={busy}
      color={color}
      answers={
        <button
          type="submit"
          className="main"
          disabled={busy || !online || !firstName.trim()}
        >
          {busy
            ? 'Salvando…'
            : state === 'unsure'
              ? 'Tentar de novo'
              : 'Salvar'}
        </button>
      }
      onAnswer={(close) =>
        void saving.save().then(() => {
          if (saving.snapshot().state === 'done') close();
        })
      }
      onClose={onClose}
    >
      <div className="saving-contact">
        <p>
          {formatPhone(number)}
          <Whose part={part} />
        </p>
        <Field
          name="Nome"
          value={firstName}
          busy={busy}
          onWrite={(firstName) => saving.write({ firstName })}
        />
        <Field
          name="Sobrenome"
          value={lastName}
          busy={busy}
          onWrite={(lastName) => saving.write({ lastName })}
        />
        <label className="also">
          Sincronizar com o celular
          <input
            type="checkbox"
            role="switch"
            checked={onPhone === true}
            // Until it is read, nobody knows how it is.
            disabled={busy || (saved && !view.read)}
            onChange={(event) =>
              saving.write({ onPhone: event.target.checked })
            }
          />
        </label>
      </div>
      {problem && <p role="alert">{problem}</p>}
    </Asking>
  );
}

function Field({
  name,
  value,
  busy,
  onWrite,
}: {
  name: string;
  value: string;
  busy: boolean;
  onWrite: (value: string) => void;
}) {
  return (
    <label className="field">
      <span>{name}</span>
      <input
        type="text"
        value={value}
        // With an accent, an emoji or another alphabet it still fits in what the CLI takes.
        maxLength={80}
        autoComplete="off"
        spellCheck={false}
        readOnly={busy}
        onChange={(event) => onWrite(event.target.value)}
      />
    </label>
  );
}

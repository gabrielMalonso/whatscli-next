import { useState } from 'react';
import { initialsOf } from '../account.tsx';
import { isOn, nameIn } from '../accounts.ts';
import type { AccountView } from '../accounts.ts';
import { manageAccount } from '../bridge.ts';
import type { AccountChange } from '../bridge.ts';
import { Icon } from '../list/icons.tsx';
import { formatPhone } from '../list/text.ts';
import { AccountColor } from '../settings/Colors.tsx';
import type { Use } from '../settings/controls.tsx';
import { colorOf } from '../settings/preferences.ts';
import { tinted } from '../tint.tsx';
import { useChanging } from './changing.ts';
import { Removing } from './Removing.tsx';
import './managing.css';

/** The accounts of this app, in the settings. */
export function Accounts({
  views,
  onAdd,
  ...use
}: Use & { views: readonly AccountView[]; onAdd: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <>
      <div className="box">
        {views.map((view) => (
          <Managed
            key={view.account}
            {...use}
            account={view}
            views={views}
            open={open === view.account}
            onOpen={() => setOpen(open === view.account ? null : view.account)}
          />
        ))}
      </div>
      <button type="button" className="go add" onClick={onAdd}>
        Adicionar conta
      </button>
    </>
  );
}

function Managed({
  account,
  views,
  open,
  onOpen,
  ...use
}: Use & {
  account: AccountView;
  views: readonly AccountView[];
  open: boolean;
  onOpen: () => void;
}) {
  const { name, host, keepRunning, outside } = account;
  const { busy, problem, run } = useChanging();
  const [removing, setRemoving] = useState(false);
  const change = (wanted: AccountChange) =>
    run(() => manageAccount(account.account, wanted));
  const on = isOn(account);
  return (
    <div className="managed">
      <div className="option">
        <button
          type="button"
          className={on ? 'who' : 'who faded'}
          aria-expanded={open}
          onClick={onOpen}
        >
          <span
            {...tinted(colorOf(use.values, views, account), 'tile')}
            aria-hidden="true"
          >
            {initialsOf(account)}
          </span>
          <span className="named">
            <bdi>{name}</bdi>
            <small>{formatPhone(`+${account.account}`)}</small>
          </span>
          {host !== null && (
            <span title={`Roda em ${host}`}>
              <Icon name="computer" label="Roda em outro computador" />
            </span>
          )}
        </button>
        <input
          type="checkbox"
          role="switch"
          aria-label={`${name} ativa`}
          title={on ? 'Desativar' : 'Ativar'}
          checked={on}
          disabled={busy}
          onChange={() =>
            void change({ change: on ? 'deactivate' : 'activate' })
          }
        />
      </div>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      {open && (
        <div className="more">
          <label className="option">
            <span className="named">Nome</span>
            <Name
              key={name}
              name={name}
              onName={(name) => void change({ change: 'rename', name })}
            />
          </label>
          {views.length > 1 && (
            <div className="option">
              <span className="named">Cor</span>
              <AccountColor
                {...use}
                account={account.account}
                called={nameIn(views, account)}
              />
            </div>
          )}
          {host !== null ? (
            <p className="option">Roda em outro computador</p>
          ) : outside ? (
            <p className="option">Ligada por fora do app</p>
          ) : (
            <div className="option">
              <span className="named">Com o app fechado</span>
              <span
                className="either"
                role="radiogroup"
                aria-label="Com o app fechado"
              >
                {([false, true] as const).map((value) => (
                  <label key={String(value)}>
                    <input
                      type="radio"
                      name={`keep-running-${account.account}`}
                      checked={keepRunning === value}
                      onChange={() =>
                        void change({ change: 'keep-running', value })
                      }
                    />
                    {value ? 'Continua' : 'Desliga'}
                  </label>
                ))}
              </span>
            </div>
          )}
          <div className="option">
            <button
              type="button"
              className="remove"
              onClick={() => setRemoving(true)}
            >
              Remover conta
            </button>
          </div>
        </div>
      )}
      {removing && (
        <Removing account={account} onClose={() => setRemoving(false)} />
      )}
    </div>
  );
}

/** It is kept when the person leaves it, or with Enter. Esc gives up. */
function Name({
  name,
  onName,
}: {
  name: string;
  onName: (name: string) => void;
}) {
  return (
    <input
      type="text"
      aria-label="Nome"
      defaultValue={name}
      maxLength={60}
      spellCheck={false}
      onBlur={({ currentTarget: field }) => {
        const wanted = field.value.trim();
        if (wanted && wanted !== name) onName(wanted);
        else field.value = name;
      }}
      onKeyDown={(event) => {
        const { key, currentTarget: field } = event;
        if (key !== 'Enter' && key !== 'Escape') return;
        // Not of the settings, which it would close.
        event.preventDefault();
        if (key === 'Escape') field.value = name;
        field.blur();
      }}
    />
  );
}

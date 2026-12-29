import { useState } from 'react';
import { describe } from '../account.tsx';
import { AccountPicture } from '../AccountPicture.tsx';
import { isOn, nameIn } from '../accounts.ts';
import type { AccountView } from '../accounts.ts';
import { manageAccount } from '../bridge.ts';
import type { AccountChange } from '../bridge.ts';
import { Icon } from '../list/icons.tsx';
import { formatPhone } from '../list/text.ts';
import { AccountColor } from '../settings/Colors.tsx';
import { Option } from '../settings/controls.tsx';
import type { Use } from '../settings/controls.tsx';
import { colorOf } from '../settings/preferences.ts';
import { tinted } from '../tint.tsx';
import { useChanging } from './changing.ts';
import { Removing } from './Removing.tsx';
import './managing.css';

/** The accounts of this app, in the settings: all of them side by side, and one below. */
export function Accounts({
  views,
  onAdd,
  ...use
}: Use & { views: readonly AccountView[]; onAdd: () => void }) {
  const [chosen, setChosen] = useState(views[0]!.account);
  // The chosen one can have just left the app. Without any, these settings are not there.
  const account = views.find((view) => view.account === chosen) ?? views[0]!;
  // It stays, also when another one is put before it in the bar.
  if (account.account !== chosen) setChosen(account.account);
  return (
    <>
      <div className="known" role="group" aria-label="Contas">
        {views.map((view) => {
          const [state, tone, sign] = describe(view);
          const called = nameIn(views, view);
          return (
            <button
              key={view.account}
              type="button"
              className={isOn(view) ? undefined : 'faded'}
              title={`${called}, ${state}`}
              aria-label={`${called}, ${state}`}
              aria-pressed={view === account}
              onClick={() => setChosen(view.account)}
            >
              <span
                {...tinted(colorOf(use.values, views, view), 'tile')}
                aria-hidden="true"
              >
                <AccountPicture account={view} />
                <span className={`sign ${tone}`}>
                  {sign && <Icon name={sign} />}
                </span>
              </span>
              <bdi>{view.name}</bdi>
            </button>
          );
        })}
        <button type="button" aria-label="Adicionar conta" onClick={onAdd}>
          <span className="empty">
            <Icon name="plus" />
          </span>
          Adicionar
        </button>
      </div>
      {/* All of them, so that what one could not do is said also with another one chosen. */}
      {views.map((view) => (
        <Managed
          key={view.account}
          {...use}
          account={view}
          views={views}
          shown={view === account}
        />
      ))}
    </>
  );
}

function Managed({
  account,
  views,
  shown,
  ...use
}: Use & {
  account: AccountView;
  views: readonly AccountView[];
  shown: boolean;
}) {
  const { name, host, keepRunning, outside } = account;
  const { busy, problem, run } = useChanging();
  const [removing, setRemoving] = useState(false);
  const change = (wanted: AccountChange) =>
    run(() => manageAccount(account.account, wanted));
  const on = isOn(account);
  const called = nameIn(views, account);
  const [state, tone] = describe(account);
  if (!shown)
    return (
      problem && (
        <p className="problem" role="alert">
          {called}: {problem}
        </p>
      )
    );
  return (
    <div className="managed" role="group" aria-label={called}>
      <Name
        key={name}
        name={name}
        onName={(name) => void change({ change: 'rename', name })}
      />
      <p>
        {formatPhone(`+${account.account}`)}
        {tone !== 'good' && ` · ${state}`}
      </p>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      {views.length > 1 && (
        <>
          <h3>Cor</h3>
          <AccountColor {...use} account={account.account} called={called} />
        </>
      )}
      <div className="rest">
        <Option icon="power" label="Ligada">
          <input
            type="checkbox"
            role="switch"
            aria-label="Ligada"
            checked={on}
            disabled={busy}
            onChange={() =>
              void change({ change: on ? 'deactivate' : 'activate' })
            }
          />
        </Option>
        {host !== null ? (
          <Option
            icon="computer"
            label="Roda em outro computador"
            full={`Roda em ${host}`}
          />
        ) : on && outside ? (
          <Option icon="computer" label="Ligada por fora do app" />
        ) : (
          <Option icon="computer" label="Continuar com o app fechado">
            <input
              type="checkbox"
              role="switch"
              aria-label="Continuar com o app fechado"
              checked={keepRunning}
              onChange={(event) =>
                void change({
                  change: 'keep-running',
                  value: event.target.checked,
                })
              }
            />
          </Option>
        )}
        <button
          type="button"
          className="option remove"
          onClick={() => setRemoving(true)}
        >
          <Icon name="trash" />
          Remover conta
        </button>
      </div>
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
    <label className="name" title="Mudar o nome">
      {/* As wide as what is in it, so that the pencil is beside the name. */}
      <span data-name={name}>
        <input
          type="text"
          aria-label="Nome"
          defaultValue={name}
          maxLength={60}
          size={1}
          spellCheck={false}
          onInput={({ currentTarget: field }) => {
            field.parentElement!.dataset.name = field.value;
          }}
          onBlur={({ currentTarget: field }) => {
            const wanted = field.value.trim();
            if (wanted && wanted !== name) return onName(wanted);
            field.value = name;
            field.parentElement!.dataset.name = name;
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
      </span>
      <Icon name="edit" />
    </label>
  );
}

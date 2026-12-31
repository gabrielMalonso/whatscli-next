import { initialsOf } from '../account.tsx';
import type { Named } from '../account.tsx';
import type { AccountView } from '../accounts.ts';
import { chooseCli, manageAccount } from '../bridge.ts';
import { tinted } from '../tint.tsx';
import { useChanging } from './changing.ts';
import './managing.css';

/** In place of the chats of an account that the person turned off. */
export function Off({ part: { account, color } }: { part: Named }) {
  const { busy, problem, run } = useChanging();
  const activate = () => manageAccount(account.account, { change: 'activate' });
  return (
    <main className="details turned-off faded">
      <span {...tinted(color, 'tile')} aria-hidden="true">
        {initialsOf(account)}
      </span>
      <h1>{account.name} está desativada</h1>
      {problem && (
        <p className="reason" role="alert">
          {problem}
        </p>
      )}
      <button
        type="button"
        className="go"
        disabled={busy}
        onClick={() => void run(activate)}
      >
        Ativar
      </button>
    </main>
  );
}

/** What the app itself can do about an account that did not connect. */
export function Fix({ account: { account, next } }: { account: AccountView }) {
  const { busy, problem, run } = useChanging();
  if (!next) return null;
  const change = next === 'restart' ? next : 'turn-on';
  const turnOn = () => manageAccount(account, { change });
  return (
    <div className="fix">
      {problem && (
        <p className="reason" role="alert">
          {problem}
        </p>
      )}
      <button
        type="button"
        className="go"
        disabled={busy}
        onClick={() => void run(next === 'choose-cli' ? chooseCli : turnOn)}
      >
        {next === 'choose-cli' ? 'Escolher a pasta' : 'Ligar'}
      </button>
    </div>
  );
}

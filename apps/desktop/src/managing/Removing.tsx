import { useState } from 'react';
import type { AccountView } from '../accounts.ts';
import { Asking } from '../asking/Asking.tsx';
import { manageAccount } from '../bridge.ts';
import { useChanging } from './changing.ts';

/**
 * Asks before an account leaves the app. One that the app made leaves the phone too. For another
 * one of this computer that is a choice apart, because agents can count on it, and one of another
 * computer only leaves the app.
 */
export function Removing({
  account: { account, name, host, addedHere },
  onClose,
}: {
  account: AccountView;
  onClose: () => void;
}) {
  const [unlink, setUnlink] = useState(addedHere && host === null);
  /** WhatsApp did not confirm: the person can still take it out of the app alone. */
  const [failed, setFailed] = useState(false);
  const { busy, problem, run } = useChanging();
  const remove = async (unlink: boolean) => {
    const done = await run(() =>
      manageAccount(account, { change: 'remove', unlink }),
    );
    if (!done) setFailed(unlink);
  };
  return (
    <Asking
      title={`Remover ${name}?`}
      said={
        host !== null
          ? 'Ela sai só do app.'
          : `${addedHere ? 'Ela sai também do celular. ' : ''}O histórico fica neste computador.`
      }
      careful
      busy={busy}
      answers={
        <>
          {failed && (
            <button
              type="button"
              aria-label="Tirar só do app"
              disabled={busy}
              onClick={() => void remove(false)}
            >
              Só do app
            </button>
          )}
          <button
            type="button"
            className="bad"
            disabled={busy}
            onClick={() => void remove(unlink)}
          >
            {busy ? 'Removendo…' : 'Remover'}
          </button>
        </>
      }
      onClose={onClose}
    >
      {host === null && !addedHere && (
        <label className="also">
          Desconectar do celular
          <input
            type="checkbox"
            role="switch"
            checked={unlink}
            disabled={busy}
            onChange={(event) => setUnlink(event.target.checked)}
          />
        </label>
      )}
      {problem && <p role="alert">{problem}</p>}
    </Asking>
  );
}

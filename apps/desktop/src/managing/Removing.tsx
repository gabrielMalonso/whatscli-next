import { useEffect, useRef, useState } from 'react';
import type { AccountView } from '../accounts.ts';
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
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const [unlink, setUnlink] = useState(addedHere && host === null);
  /** WhatsApp did not confirm: the person can still take it out of the app alone. */
  const [failed, setFailed] = useState(false);
  const { busy, problem, run } = useChanging();
  useEffect(() => {
    dialog.current!.showModal();
    cancel.current!.focus();
  }, []);
  const remove = async (unlink: boolean) => {
    const done = await run(() =>
      manageAccount(account, { change: 'remove', unlink }),
    );
    if (!done) setFailed(unlink);
  };
  return (
    <dialog
      ref={dialog}
      className="removing"
      aria-labelledby="removing-title"
      // It is already leaving the phone, and nothing takes that back.
      onCancel={(event) => busy && event.preventDefault()}
      onClose={onClose}
    >
      <h2 id="removing-title">Remover {name}?</h2>
      <p>
        {unlink ? 'Ela sai do app e do celular.' : 'Ela sai só do app.'}
        {host === null && ' O histórico fica neste computador.'}
      </p>
      {host === null && !addedHere && (
        <label>
          <input
            type="checkbox"
            role="switch"
            checked={unlink}
            disabled={busy}
            onChange={(event) => setUnlink(event.target.checked)}
          />
          Desconectar também do celular
        </label>
      )}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <footer>
        {failed && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void remove(false)}
          >
            Tirar só do app
          </button>
        )}
        <button
          type="button"
          className="remove"
          disabled={busy}
          onClick={() => void remove(unlink)}
        >
          {busy ? 'Removendo…' : failed ? 'Tentar de novo' : 'Remover'}
        </button>
        <button
          ref={cancel}
          type="button"
          disabled={busy}
          onClick={() => dialog.current!.close()}
        >
          Cancelar
        </button>
      </footer>
    </dialog>
  );
}

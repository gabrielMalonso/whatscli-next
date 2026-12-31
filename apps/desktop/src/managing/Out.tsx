import { useCallback, useEffect, useState } from 'react';
import type { Named } from '../account.tsx';
import { AccountPicture } from '../AccountPicture.tsx';
import { relink, relinkingCode, stopRelinking } from '../bridge.ts';
import type { PairingStep } from '../bridge.ts';
import { formatPhone } from '../list/text.ts';
import { Trouble } from '../settings/controls.tsx';
import { tinted } from '../tint.tsx';
import { Code, Failed, isStopped, usePairing } from './Adding.tsx';
import { useChanging } from './changing.ts';
import { Linking, Scan } from './First.tsx';
import './first.css';

/**
 * In place of the chats of an account that the phone took this computer out of. Linked again, it
 * is the same account, and this goes away by itself.
 */
export function Out({ part: { account, color } }: { part: Named }) {
  const [reading, setReading] = useState(false);
  if (reading)
    return (
      <Reading account={account.account} onCancel={() => setReading(false)} />
    );
  return (
    <main className="details turned-off">
      <span {...tinted(color, 'tile')} aria-hidden="true">
        <AccountPicture account={account} />
      </span>
      <h1>O celular desligou este computador</h1>
      <p>Suas conversas continuam aqui.</p>
      <button type="button" className="go" onClick={() => setReading(true)}>
        Ler o QR de novo
      </button>
    </main>
  );
}

function Reading({
  account,
  onCancel,
}: {
  account: string;
  onCancel: () => void;
}) {
  const link = useCallback(
    (tell: (step: PairingStep) => void) => relink(account, tell),
    [account],
  );
  const { step, failure, over, again } = usePairing(true, undefined, link);
  // Left for another account too: nobody waits for the phone any more.
  useEffect(() => () => void stopRelinking(account).catch(() => {}), [account]);
  const [code, setCode] = useState<{ code: string; over: number } | null>(null);
  const { busy, problem, run } = useChanging();
  const typing = code?.over === over && !isStopped(step);
  const ask = () =>
    void run(async () => setCode({ code: await relinkingCode(account), over }));
  const other = (
    <>
      {(step.step === 'waiting' || step.step === 'qr') && (
        <button
          type="button"
          className="other"
          disabled={busy || step.step !== 'qr'}
          onClick={typing ? () => setCode(null) : ask}
        >
          {typing ? 'Usar o QR code' : 'Usar o número'}
        </button>
      )}
      <Trouble said={problem} />
      <button type="button" className="other" onClick={onCancel}>
        Cancelar
      </button>
    </>
  );
  return (
    <main className="details first linking">
      {failure ? (
        <div className="step">
          <Failed title="Ler o QR de novo" failure={failure} onAgain={again} />
        </div>
      ) : step.step === 'other-number' ? (
        <div className="step" role="alert">
          <h1>Outro número leu o QR</h1>
          <p>
            Nada mudou aqui. Use o celular do{' '}
            <span className="number">{formatPhone(`+${account}`)}</span>.
          </p>
          <button type="button" className="go" onClick={again}>
            Ler o QR de novo
          </button>
        </div>
      ) : step.step === 'linking' ? (
        <Linking />
      ) : typing ? (
        <div className="step">
          <Code code={code.code} />
          {other}
        </div>
      ) : (
        <Scan step={step} onAgain={again}>
          {other}
        </Scan>
      )}
    </main>
  );
}

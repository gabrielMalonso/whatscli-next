import { useCallback, useState } from 'react';
import type { ReactNode } from 'react';
import { finishPairing, openAddress } from '../bridge.ts';
import { Trouble } from '../settings/controls.tsx';
import { ByNumber, Failed, isStopped, Square, usePairing } from './Adding.tsx';
import { useChanging } from './changing.ts';
import './first.css';

/** Nobody has to think of a name for the only account. The settings change it. */
const name = 'WhatsApp';
const about =
  'https://github.com/gabrielMalonso/whatscli-next/blob/main/apps/desktop/docs/app-nao-oficial.md';

/**
 * All of the window while the app has no account: the QR of the first one. Once the phone confirms,
 * also when the app had ended there, the account comes in by itself.
 */
export function First({
  begins,
  onAdded,
}: {
  /** Not after the person took the last one out: maybe they want no other. */
  begins: boolean;
  onAdded: (account: string) => void;
}) {
  const enter = useCallback(
    (number: string) => finishPairing(name).then(() => onAdded(number)),
    [onAdded],
  );
  const { step, failure, over, again } = usePairing(begins, enter);
  const [byNumber, setByNumber] = useState(false);
  const typing = byNumber && !isStopped(step);
  const canChoose = step.step === 'waiting' || step.step === 'qr';
  const other = canChoose && (
    <button
      type="button"
      className="other"
      onClick={() => setByNumber(!byNumber)}
    >
      {byNumber ? 'Usar o QR code' : 'Usar o número'}
    </button>
  );
  return (
    <main className="details first linking">
      {failure ? (
        <div className="step">
          <Failed title="WhatsNext" failure={failure} onAgain={again} />
        </div>
      ) : step.step === 'linking' ? (
        <Linking />
      ) : typing ? (
        <div className="step">
          <ByNumber key={over} ready={step.step === 'qr'} />
          {other}
        </div>
      ) : (
        <Scan step={step} onAgain={again}>
          {other}
        </Scan>
      )}
      <About />
    </main>
  );
}

export const Linking = () => (
  <div className="step">
    <h1>Conectando…</h1>
    <span className="blank" role="status" />
  </div>
);

/** The QR, and beside it what to do. */
export function Scan({
  children,
  ...square
}: Parameters<typeof Square>[0] & { children: ReactNode }) {
  return (
    <div className="scan">
      <Square {...square} />
      <div>
        <h1>Leia com o celular</h1>
        <ol>
          <li>Abra o WhatsApp no celular</li>
          <li>
            Toque em <b>Dispositivos conectados</b> e em{' '}
            <b>Conectar dispositivo</b>
          </li>
          <li>Aponte para este código</li>
        </ol>
        {children}
      </div>
    </div>
  );
}

function About() {
  const { problem, run } = useChanging();
  return (
    <footer>
      <p>
        App não oficial.{' '}
        <button
          type="button"
          className="other"
          onClick={() => void run(() => openAddress(about))}
        >
          Saiba mais
        </button>
      </p>
      <Trouble said={problem} />
    </footer>
  );
}

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode, SubmitEvent } from 'react';
import { AccountPicture } from '../AccountPicture.tsx';
import type { Accounts } from '../accounts.ts';
import {
  chooseCli,
  codeFor,
  finishPairing,
  pair,
  stopPairing,
} from '../bridge.ts';
import type { PairingStep } from '../bridge.ts';
import { IconButton } from '../list/IconButton.tsx';
import { Icon } from '../list/icons.tsx';
import { formatPhone } from '../list/text.ts';
import { failureOf } from '../media/files.ts';
import { usePreferences } from '../settings/context.ts';
import { Trouble } from '../settings/controls.tsx';
import { colorOf } from '../settings/preferences.ts';
import { tinted } from '../tint.tsx';
import { Modal } from '../modal/Modal.tsx';
import { useChanging } from './changing.ts';
import './managing.css';
import './adding.css';

type Failure = ReturnType<typeof failureOf>;

/**
 * Has the dialog over the app, which gets how to open it. Outside of it, because the first account
 * changes all that is on screen, and must not open the dialog again.
 */
export function WithAdding({
  children,
  ...props
}: {
  accounts: Accounts;
  /** An account to show: the new one, or the one that was there already. */
  onAdded: (account: string) => void;
  children: (add: () => void) => ReactNode;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <>
      {children(() => setAdding(true))}
      {adding && <Adding {...props} onClose={() => setAdding(false)} />}
    </>
  );
}

/**
 * Links an account from its start, or, when it does not `begin` by itself, once `again` is called.
 * With `enter`, always the same function, the account needs no name from the person. `link`, the
 * same, begins.
 */
export function usePairing(
  begins = true,
  enter?: (number: string) => Promise<void>,
  link = pair,
) {
  const [step, setStep] = useState<PairingStep>({
    step: begins ? 'waiting' : 'paused',
  });
  const [failure, setFailure] = useState<Failure | null>(null);
  /** One more when the code that is on screen is no longer good. */
  const [over, setOver] = useState(0);
  const [turn, setTurn] = useState(begins ? 1 : 0);
  useEffect(() => {
    if (!turn) return;
    let here = true;
    const fail = (error: unknown) => {
      if (here) setFailure(failureOf(error));
    };
    link((next) => {
      if (!here) return;
      if (next.step === 'code-over') setOver((count) => count + 1);
      else if (next.step === 'linked' && enter) {
        setStep({ step: 'linking' });
        enter(next.number).catch(fail);
      } else setStep(next);
    }).catch(fail);
    return () => {
      here = false;
    };
  }, [turn, enter, link]);
  const again = () => {
    setFailure(null);
    setStep({ step: 'waiting' });
    setTurn((turn) => turn + 1);
  };
  return { step, failure, over, again };
}

/** Whether the place of the QR says something else, also to who uses the number. */
export const isStopped = ({ step }: PairingStep): boolean =>
  step === 'offline' || step === 'paused';

/** The QR, or in its place what there is instead. */
export function Square({
  step,
  onAgain,
}: {
  step: PairingStep;
  onAgain: () => void;
}) {
  if (step.step === 'qr') return <Qr png={step.png} />;
  if (step.step === 'offline')
    return (
      <div className="blank" role="status">
        <strong>Sem internet</strong>
        Vamos continuar assim que ela voltar.
      </div>
    );
  if (step.step === 'paused')
    return (
      <div className="blank">
        <button type="button" className="go" onClick={onAgain}>
          Mostrar o QR
        </button>
      </div>
    );
  return <span className="blank" role="status" aria-label="Carregando" />;
}

/**
 * Adds an account: its QR, or a code for its number, and then its name. Closed before the phone
 * confirms, it leaves nothing on and nothing in the list.
 */
function Adding({
  accounts,
  onAdded,
  onClose,
}: {
  accounts: Accounts;
  onAdded: (account: string) => void;
  onClose: () => void;
}) {
  const inside = useRef<HTMLDivElement>(null);
  const { step, failure, over, again } = usePairing();
  const [byNumber, setByNumber] = useState(false);
  const linked = step.step === 'linked';
  // Without a picture of it that fades: no copy is made of the QR or of the code.
  const end = () => inside.current?.closest('dialog')!.close();
  const close = useCallback(async () => {
    // At this very moment the phone can have confirmed: then the account waits for its name.
    if (await stopPairing().catch(() => true)) end();
  }, []);
  const show = (account: string) => {
    onAdded(account);
    end();
  };
  return (
    <Modal
      name="Adicionar conta"
      className="adding linking"
      stays
      onLeave={() => {
        if (!linked) void close();
      }}
      onClose={onClose}
    >
      <div ref={inside} className="step">
        {!linked && (failure || step.step !== 'linking') && (
          <IconButton
            className="leave only-icon"
            name="Fechar"
            icon="close"
            onClick={() => void close()}
          />
        )}
        {step.step === 'linked' ? (
          <Naming number={step.number} onAdded={show} />
        ) : step.step === 'already-here' ? (
          <Here accounts={accounts} number={step.number} onOpen={show} />
        ) : failure ? (
          <Failed failure={failure} onAgain={again} />
        ) : step.step === 'linking' ? (
          <>
            <h2>Conectando…</h2>
            <span className="blank" role="status" />
          </>
        ) : byNumber && !isStopped(step) ? (
          <ByNumber key={over} ready={step.step === 'qr'} />
        ) : (
          <>
            <h2>Adicionar conta</h2>
            <Square step={step} onAgain={again} />
            <Where />
          </>
        )}
        {(step.step === 'waiting' || step.step === 'qr') && !failure && (
          <button
            type="button"
            className="other"
            onClick={() => setByNumber(!byNumber)}
          >
            {byNumber ? 'Usar o QR code' : 'Usar o número'}
          </button>
        )}
      </div>
    </Modal>
  );
}

const Where = () => <p className="where">WhatsApp › Dispositivos conectados</p>;

/** In memory only, and gone with the dialog. */
function Qr({ png }: { png: string }) {
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const bytes = Uint8Array.from(atob(png), (byte) => byte.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
    image.current!.src = url;
    return () => URL.revokeObjectURL(url);
  }, [png]);
  return <img ref={image} className="qr" alt="QR code para ler no celular" />;
}

/** To type in the phone, in place of the QR. */
export const Code = ({ code }: { code: string }) => (
  <>
    <h2>Digite no celular</h2>
    <output className="code">
      {code.slice(0, 4)}-{code.slice(4)}
    </output>
    <Where />
  </>
);

/** What the person types: digits, with or without what is usual between them. */
const digitsOf = (typed: string): string => typed.replace(/[\s()+.-]/g, '');

export function ByNumber({ ready }: { ready: boolean }) {
  const [code, setCode] = useState<string | null>(null);
  const { busy, problem, run } = useChanging();
  const field = useRef<HTMLInputElement>(null);
  const ask = (event: SubmitEvent) => {
    event.preventDefault();
    const phone = digitsOf(field.current!.value);
    void run(async () => setCode(await codeFor(phone)));
  };
  if (code !== null) return <Code code={code} />;
  return (
    <form onSubmit={ask}>
      <h2>Número da conta</h2>
      <input
        ref={field}
        type="text"
        inputMode="tel"
        aria-label="Número com o código do país"
        placeholder="+55 11 90000-0000"
        autoFocus
        required
      />
      <Trouble said={problem} />
      <button type="submit" className="go" disabled={busy || !ready}>
        Continuar
      </button>
    </form>
  );
}

function Naming({
  number,
  onAdded,
}: {
  number: string;
  onAdded: (account: string) => void;
}) {
  const { busy, problem, run } = useChanging();
  const field = useRef<HTMLInputElement>(null);
  const save = (event: SubmitEvent) => {
    event.preventDefault();
    const name = field.current!.value.trim();
    void run(() => finishPairing(name)).then((done) => done && onAdded(number));
  };
  return (
    <form onSubmit={save}>
      <span className="done" aria-hidden="true">
        <Icon name="sent" />
      </span>
      <h2>{formatPhone(`+${number}`)}</h2>
      <input
        ref={field}
        type="text"
        aria-label="Nome da conta"
        placeholder="Nome da conta"
        maxLength={60}
        spellCheck={false}
        autoFocus
        required
      />
      <Trouble said={problem} />
      <button type="submit" className="go" disabled={busy}>
        Pronto
      </button>
    </form>
  );
}

/** The number that the phone gave is of an account of the app, which can be opened instead. */
function Here({
  accounts,
  number,
  onOpen,
}: {
  accounts: Accounts;
  number: string;
  onOpen: (account: string) => void;
}) {
  const views = useSyncExternalStore(accounts.subscribe, accounts.snapshot);
  const { values } = usePreferences();
  const view = views.find(({ account }) => account === number);
  return (
    <>
      <h2>Esta conta já está no app</h2>
      {view && (
        <div className="here">
          <span
            {...tinted(colorOf(values, views, view), 'tile')}
            aria-hidden="true"
          >
            <AccountPicture account={view} />
          </span>
          <bdi>{view.name}</bdi>
        </div>
      )}
      <button
        type="button"
        className="go"
        autoFocus
        onClick={() => onOpen(number)}
      >
        Abrir conta
      </button>
    </>
  );
}

export function Failed({
  title = 'Adicionar conta',
  failure: { code, reason },
  onAgain,
}: {
  title?: string;
  failure: Failure;
  onAgain: () => void;
}) {
  const { busy, problem, run } = useChanging();
  const missing = code === 'NO_CLI';
  return (
    <>
      <h2>{title}</h2>
      <p role="alert">{problem ?? reason}</p>
      {/* Another try would end the same. */}
      {code !== 'HOME_TOO_LONG' && (
        <button
          type="button"
          className="go"
          disabled={busy}
          onClick={() => {
            if (!missing) return onAgain();
            void run(async () => {
              if (await chooseCli()) onAgain();
            });
          }}
        >
          {missing ? 'Escolher a pasta' : 'Tentar de novo'}
        </button>
      )}
    </>
  );
}

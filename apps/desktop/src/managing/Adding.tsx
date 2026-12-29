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
import { Icon } from '../list/icons.tsx';
import { formatPhone } from '../list/text.ts';
import { failureOf } from '../media/files.ts';
import { usePreferences } from '../settings/context.ts';
import { colorOf } from '../settings/preferences.ts';
import { tinted } from '../tint.tsx';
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
  const dialog = useRef<HTMLDialogElement>(null);
  const [step, setStep] = useState<PairingStep>({ step: 'waiting' });
  const [failure, setFailure] = useState<Failure | null>(null);
  const [byNumber, setByNumber] = useState(false);
  /** One more when the code that is on screen is no longer good. */
  const [over, setOver] = useState(0);
  const [turn, setTurn] = useState(0);
  useEffect(() => dialog.current!.showModal(), []);
  useEffect(() => {
    let here = true;
    pair((next) => {
      if (!here) return;
      if (next.step === 'code-over') setOver((count) => count + 1);
      else setStep(next);
    }).catch((error: unknown) => {
      if (here) setFailure(failureOf(error));
    });
    return () => {
      here = false;
    };
  }, [turn]);
  const again = () => {
    setFailure(null);
    setStep({ step: 'waiting' });
    setTurn((turn) => turn + 1);
  };
  const linked = step.step === 'linked';
  const here = step.step === 'already-here';
  const close = useCallback(async () => {
    // At this very moment the phone can have confirmed: then the account waits for its name.
    if (await stopPairing().catch(() => true)) dialog.current?.close();
  }, []);
  const show = (account: string) => {
    onAdded(account);
    dialog.current!.close();
  };
  return (
    <dialog
      ref={dialog}
      className="adding"
      aria-label="Adicionar conta"
      onCancel={(event) => {
        event.preventDefault();
        if (!linked) void close();
      }}
      onClose={onClose}
    >
      <div className="step">
        {!linked && (failure || step.step !== 'linking') && (
          <button
            type="button"
            className="leave only-icon"
            aria-label="Fechar"
            title="Fechar"
            onClick={() => void close()}
          >
            <Icon name="close" />
          </button>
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
        ) : byNumber ? (
          <ByNumber key={over} ready={step.step === 'qr'} />
        ) : (
          <>
            <h2>Adicionar conta</h2>
            {step.step === 'qr' ? (
              <Qr png={step.png} />
            ) : (
              <span className="blank" role="status" aria-label="Carregando" />
            )}
            <Where />
          </>
        )}
        {!linked && !here && !failure && step.step !== 'linking' && (
          <button
            type="button"
            className="other"
            onClick={() => setByNumber(!byNumber)}
          >
            {byNumber ? 'Usar o QR code' : 'Usar o número'}
          </button>
        )}
      </div>
    </dialog>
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

/** What the person types: digits, with or without what is usual between them. */
const digitsOf = (typed: string): string => typed.replace(/[\s()+.-]/g, '');

function ByNumber({ ready }: { ready: boolean }) {
  const [code, setCode] = useState<string | null>(null);
  const { busy, problem, run } = useChanging();
  const field = useRef<HTMLInputElement>(null);
  const ask = (event: SubmitEvent) => {
    event.preventDefault();
    const phone = digitsOf(field.current!.value);
    void run(async () => setCode(await codeFor(phone)));
  };
  if (code !== null)
    return (
      <>
        <h2>Digite no celular</h2>
        <output className="code">
          {code.slice(0, 4)}-{code.slice(4)}
        </output>
        <Where />
      </>
    );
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
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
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
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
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

function Failed({
  failure: { code, reason },
  onAgain,
}: {
  failure: Failure;
  onAgain: () => void;
}) {
  const { busy, problem, run } = useChanging();
  const missing = code === 'NO_CLI';
  return (
    <>
      <h2>Adicionar conta</h2>
      <p role="alert">{problem ?? reason}</p>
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
    </>
  );
}

import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  aboutApp,
  lookForUpdate,
  openAddress,
  restartToUpdate,
} from '../bridge.ts';
import type { AppAbout, UpdateTold } from '../bridge.ts';
import { about as page } from '../managing/about.ts';
import { useChanging } from '../managing/changing.ts';
import { failureOf } from '../media/files.ts';
import { Option, Switch, Trouble } from '../settings/controls.tsx';
import type { Use } from '../settings/controls.tsx';
import { toasts } from '../toasts/all.ts';
import { update } from './told.ts';
import './updating.css';

const words = {
  ready: ['Versão nova pronta', 'Reiniciar'],
  failed: ['Não deu para atualizar', 'Tentar de novo'],
} as const;

const restart = (): void =>
  void restartToUpdate().catch((error: unknown) =>
    toasts.say({
      account: null,
      kind: 'error',
      text: failureOf(error).reason,
    }),
  );

/** One line, at the foot of the list and in the settings. */
export function Line({ told }: { told: NonNullable<UpdateTold> }) {
  const [text, button] = words[told];
  return (
    <p className="updating" role="status">
      <span title={text}>{text}</span>
      <button
        type="button"
        // The keyboard stays where it was: the app can also refuse.
        onMouseDown={(event) => event.preventDefault()}
        onClick={restart}
      >
        {button}
      </button>
    </p>
  );
}

const looks = {
  asking: 'Procurando…',
  bringing: 'Baixando a versão nova…',
  nothing: 'Você tem a última versão',
  unreachable: 'Sem resposta agora',
} as const;

/** What the app is, and how it gets its versions. */
export function About({ told, ...use }: Use & { told: UpdateTold }) {
  const [app, setApp] = useState<AppAbout | null>(null);
  const looking = useSyncExternalStore(update.subscribe, update.looking);
  const { busy, problem, run } = useChanging();
  useEffect(() => {
    // One that came with nobody here is as old.
    update.forget();
    return update.forget;
  }, []);
  useEffect(() => {
    let isOver = false;
    void aboutApp().then((app) => {
      if (!isOver) setApp(app);
    });
    return () => {
      isOver = true;
    };
  }, []);
  if (!app) return null;
  const isLooking = looking === 'asking' || looking === 'bringing';
  return (
    <div role="group" aria-label="Versão" className="about">
      <Option icon="info" label={`Versão ${app.version}`}>
        {told ? (
          <Line told={told} />
        ) : (
          app.updates && (
            <>
              <span role="status">{looking && looks[looking]}</span>
              {!isLooking && (
                <button
                  type="button"
                  className="other"
                  disabled={busy}
                  onClick={() => void run(lookForUpdate)}
                >
                  Procurar
                </button>
              )}
            </>
          )
        )}
      </Option>
      {app.updates && (
        <Switch
          {...use}
          icon="bulb"
          name="testVersions"
          label="Versões de teste"
          full="Receber também as versões que ainda não são para todos"
        />
      )}
      <Trouble said={problem} />
      <p className="official">
        App não oficial.{' '}
        <button type="button" onClick={() => void run(() => openAddress(page))}>
          Saiba mais
        </button>
      </p>
    </div>
  );
}

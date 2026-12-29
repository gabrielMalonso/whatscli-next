import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { AccountView } from '../accounts.ts';
import { command, mac } from '../conversation/typing.ts';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import type { Lists } from '../list/lists.ts';
import type { Way } from '../list/way.ts';
import { leave } from '../motion.ts';
import type { Mutes } from '../muting/mutes.ts';
import { BackgroundChoice, ColorChoice } from './Colors.tsx';
import { Either, Switch } from './controls.tsx';
import type { Use } from './controls.tsx';
import { Accounts } from '../managing/Accounts.tsx';
import { MutedChats } from './Muted.tsx';
import { Sounds } from './Sounds.tsx';
import type { Preferences } from './preferences.ts';
import { Transcribing, transcribing } from './Transcribing.tsx';
import { Zooming } from './Zooming.tsx';
import './settings.css';

type Props = {
  preferences: Preferences;
  mutes: Mutes;
  views: readonly AccountView[];
  lists: Lists;
  /** The section to start at, when something needs an answer from it. */
  asked: string | null;
  onAdd: () => void;
  onClose: () => void;
};

/** Each section, in order. A new option is a line in one of them. */
const sections: readonly {
  name: string;
  icon: IconName;
  Content: (props: Use & Props) => ReactNode;
}[] = [
  { name: 'Aparência', icon: 'look', Content: Look },
  { name: 'Lista', icon: 'rows', Content: Rows },
  { name: 'Notificações', icon: 'bell', Content: Notifying },
  { name: 'Áudio', icon: 'audio', Content: Sounds },
  { name: 'Contas', icon: 'person', Content: Accounts },
  { name: transcribing, icon: 'text', Content: Transcribing },
  { name: 'Atalhos', icon: 'keys', Content: Shortcuts },
];

/**
 * In the place of the list and the conversation, which wait behind it as they were. It is an open
 * `dialog`, without being modal, so that their keys stand down as with any other.
 */
export function Settings(props: Props) {
  const { preferences, asked, onClose } = props;
  const values = useSyncExternalStore(
    preferences.subscribe,
    preferences.snapshot,
  );
  const failed = useSyncExternalStore(
    preferences.subscribe,
    preferences.problem,
  );
  const [section, setSection] = useState(
    () => sections.find(({ name }) => name === asked) ?? sections[0]!,
  );
  /** Which way the section is from the one before, once there was one. */
  const [way, setWay] = useState<Way | null>(null);
  /** In a narrow window, only the sections or the content are on screen. */
  const [reading, setReading] = useState(asked !== null);
  const dialog = useRef<HTMLDialogElement>(null);
  const chosen = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    chosen.current!.focus();
    const element = dialog.current!;
    return () => leave(element, element.className, () => true);
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A question over them takes it.
      if (document.querySelector('dialog:modal')) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const { name, Content } = section;
  return (
    <dialog
      ref={dialog}
      open
      className={reading ? 'settings reading' : 'settings'}
      aria-label="Configurações"
    >
      <div className="sections">
        <header>
          <button
            type="button"
            className="only-icon"
            aria-label="Voltar às conversas"
            onClick={onClose}
          >
            <Icon name="back" />
          </button>
          <h1>Configurações</h1>
        </header>
        <nav aria-label="Seções">
          {sections.map((one) => (
            <button
              key={one.name}
              ref={one === section ? chosen : undefined}
              type="button"
              aria-current={one === section}
              onClick={() => {
                flushSync(() => {
                  if (one !== section)
                    setWay(
                      sections.indexOf(one) > sections.indexOf(section)
                        ? 'down'
                        : 'up',
                    );
                  setSection(one);
                  setReading(true);
                });
                body.current!.scrollTop = 0;
                body.current!.focus({ preventScroll: true });
              }}
            >
              <Icon name={one.icon} />
              {one.name}
            </button>
          ))}
        </nav>
      </div>
      <section className="options" data-way={way} aria-label={name}>
        <header>
          <button
            type="button"
            className="to-sections only-icon"
            aria-label="Voltar"
            onClick={() => {
              flushSync(() => setReading(false));
              chosen.current!.focus();
            }}
          >
            <Icon name="back" />
          </button>
          <h2 key={name}>{name}</h2>
        </header>
        {failed && (
          <p className="problem" role="alert">
            Não foi possível guardar.
          </p>
        )}
        <div key={name} ref={body} className="body" tabIndex={-1}>
          <Content {...props} values={values} set={preferences.set} />
        </div>
      </section>
    </dialog>
  );
}

function Look({ views, ...use }: Use & Props) {
  return (
    <>
      <div className="sample pattern" role="img" aria-label="Amostra">
        <p>Que horas a loja fecha?</p>
        <p className="own">Às 18h.</p>
        <p className="agent">Na sexta, às 20h.</p>
      </div>
      <div className="box">
        <ColorChoice {...use} several={views.length > 1} />
        <BackgroundChoice {...use} />
        <Switch
          {...use}
          name="pattern"
          icon="image"
          label="Desenho"
          full="Desenho no fundo da conversa"
        />
        <Either
          {...use}
          name="pace"
          icon="motion"
          label="Ritmo"
          full="Ritmo das animações"
          options={[
            ['calm', 'Discreto'],
            ['natural', 'Natural'],
            ['loose', 'Solto'],
          ]}
        />
        <Zooming {...use} />
      </div>
    </>
  );
}

function Rows(use: Use) {
  return (
    <div className="box">
      <Either
        {...use}
        name="compact"
        icon="rows"
        label="Linhas"
        full="Tamanho das linhas"
        options={[
          [false, 'Confortável'],
          [true, 'Compacta'],
        ]}
      />
    </div>
  );
}

const hours = Array.from({ length: 24 }, (_, hour) => hour);

function Hour({
  name,
  value,
  other,
  disabled,
  onChange,
}: {
  name: string;
  value: number;
  /** The other end: a silence that ends as it starts would be none. */
  other: number;
  disabled: boolean;
  onChange: (hour: number) => void;
}) {
  return (
    <select
      aria-label={name}
      title={name}
      value={value}
      disabled={disabled}
      onChange={(event) => onChange(Number(event.target.value))}
    >
      {hours.map((hour) => (
        <option key={hour} value={hour} disabled={hour === other}>
          {hour}h
        </option>
      ))}
    </select>
  );
}

function Notifying({ mutes, views, lists, ...use }: Use & Props) {
  const { values, set } = use;
  const off = !values.notify;
  const { quietFrom, quietTo } = values;
  return (
    <>
      {!mac && <p className="aside">Só no macOS, por enquanto.</p>}
      <div className="box">
        <Switch
          {...use}
          name="notify"
          icon="bell"
          label="Notificações"
          full="Notificações neste computador"
        />
        <Switch
          {...use}
          name="text"
          icon="chat"
          label="Texto"
          full="Mostrar o texto da mensagem"
          disabled={off}
        />
        <Switch
          {...use}
          name="sound"
          icon="sound"
          label="Som"
          full="Som das notificações"
          disabled={off}
        />
        <Switch
          {...use}
          name="groups"
          icon="group"
          label="Grupos"
          full="Notificações de grupos"
          disabled={off}
        />
        <Switch
          {...use}
          name="quiet"
          icon="moon"
          label="Silêncio"
          full="Horário de silêncio"
          disabled={off}
        >
          {values.quiet && (
            <span className="hours">
              <Hour
                name="Começo do silêncio"
                value={quietFrom}
                other={quietTo}
                disabled={off}
                onChange={(quietFrom) => void set({ quietFrom })}
              />
              –
              <Hour
                name="Fim do silêncio"
                value={quietTo}
                other={quietFrom}
                disabled={off}
                onChange={(quietTo) => void set({ quietTo })}
              />
            </span>
          )}
        </Switch>
      </div>
      <MutedChats values={values} mutes={mutes} views={views} lists={lists} />
    </>
  );
}

/** Only keys that the app has. Whoever changes one changes it here. */
const shortcuts: readonly [string, readonly [string, ...string[]][]][] = [
  [
    'Em qualquer lugar',
    [
      ['Buscar', `${command}K`, '/'],
      ['Conversas 1 a 9', `${command}1 – ${command}9`],
      ['Conversa anterior', mac ? '⌃Tab' : 'Ctrl+Tab'],
      ['Configurações', `${command},`],
      ['Zoom', `${command}+`, `${command}−`, `${command}0`],
      ['Fechar', 'Esc'],
    ],
  ],
  [
    'Lista',
    [
      ['Escolher', '↑', '↓'],
      ['Saltar', 'Page Up', 'Page Down', 'Home', 'End'],
      ['Abrir', 'Enter'],
      ['Filtros', '1', '2', '3', '4'],
      ['Botões da conversa', 'Tab'],
      ['Menu', 'Shift+F10'],
    ],
  ],
  [
    'Conversa',
    [
      ['Enviar', 'Enter'],
      ['Nova linha', 'Shift+Enter'],
      ['Emoji', ':cora'],
      ['Cancelar a resposta', 'Esc'],
    ],
  ],
  [
    'Fotos e vídeos',
    [
      ['Outra foto', '←', '→'],
      ['Zoom da foto', `${command}+`, `${command}−`, `${command}0`],
      ['5 segundos do vídeo', '←', '→'],
      ['Tocar ou pausar', 'Espaço'],
    ],
  ],
];

function Shortcuts() {
  return shortcuts.map(([where, rows]) => (
    <div key={where} role="group" aria-label={where}>
      <h3>{where}</h3>
      <div className="box">
        {rows.map(([what, ...keys]) => (
          <div key={what} className="option">
            <span className="named">{what}</span>
            <span className="keys">
              {keys.map((key) => (
                <kbd key={key}>{key}</kbd>
              ))}
            </span>
          </div>
        ))}
      </div>
    </div>
  ));
}

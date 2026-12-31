import {
  lazy,
  Suspense,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { AccountView } from '../accounts.ts';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import type { Lists } from '../list/lists.ts';
import type { Way } from '../list/way.ts';
import type { Mutes } from '../muting/mutes.ts';
import { usePreferences } from './context.ts';
import type { Use } from './controls.tsx';
import { Accounts } from '../managing/Accounts.tsx';
import { Look } from './Look.tsx';
import { Notifying } from './Notifying.tsx';
import { Shortcuts } from './Shortcuts.tsx';
import { Sounds, sounding } from './Sounds.tsx';
import { Writing } from './Writing.tsx';
import { update } from '../updating/told.ts';
import { Modal } from '../modal/Modal.tsx';
import './settings.css';

const AboutApp = lazy(async () => ({
  default: (await import('../updating/Updating.tsx')).About,
}));
function About({ values, set }: Use) {
  const told = useSyncExternalStore(update.subscribe, update.snapshot);
  return (
    <Suspense>
      <AboutApp values={values} set={set} told={told} />
    </Suspense>
  );
}

type Props = {
  mutes: Mutes;
  views: readonly AccountView[];
  lists: Lists;
  onAdd: () => void;
  onClose: () => void;
};
/** Something in a conversation needs the key of Groq, and then the rest of the page. */
type Asked = { asked: boolean; onAsked: () => void };

/** Each section, in order. A new option is a line in one of them. */
const sections: readonly {
  name: string;
  icon: IconName;
  Content: (props: Use & Props & Asked) => ReactNode;
}[] = [
  { name: 'Contas', icon: 'person', Content: Accounts },
  { name: 'Aparência', icon: 'look', Content: Look },
  { name: 'Conversas', icon: 'chat', Content: Writing },
  { name: sounding, icon: 'audio', Content: Sounds },
  { name: 'Notificações', icon: 'bell', Content: Notifying },
  { name: 'Atalhos', icon: 'keys', Content: Shortcuts },
  { name: 'Sobre', icon: 'info', Content: About },
];

/** A window over the list and the conversation, which wait behind it as they were. */
export function Settings({
  section: start,
  playing,
  ...props
}: Props & {
  /** The section to start at, when something needs an answer from it. */
  section: string | null;
  playing: ReactNode;
}) {
  const { onClose } = props;
  const { preferences, values } = usePreferences();
  const failed = useSyncExternalStore(
    preferences.subscribe,
    preferences.problem,
  );
  const [section, setSection] = useState(
    () => sections.find(({ name }) => name === start) ?? sections[0]!,
  );
  /** Which way the section is from the one before, once there was one. */
  const [way, setWay] = useState<Way | null>(null);
  /** In a narrow window, only the sections or the content are on screen. */
  const [reading, setReading] = useState(start !== null);
  /** Until the person goes to a section themselves. */
  const [asked, setAsked] = useState(start !== null);
  const onAsked = useCallback(() => setAsked(false), []);
  const chosen = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    chosen.current!.focus();
  }, []);
  const { name, Content } = section;
  return (
    <Modal name="Configurações" size="large" onClose={onClose}>
      <div className={reading ? 'settings reading' : 'settings'}>
        <div className="sections">
          <header>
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
                    setAsked(false);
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
            <Content
              {...props}
              asked={asked}
              onAsked={onAsked}
              values={values}
              set={preferences.set}
            />
          </div>
        </section>
      </div>
      {playing}
    </Modal>
  );
}

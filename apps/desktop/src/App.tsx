import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import type { AccountView, Accounts } from './accounts.ts';
import type { Doing, Doings } from './actions/doing.ts';
import type { Closing } from './closing.ts';
import { Conversation } from './conversation/Conversation.tsx';
import { giveBack, typeInto } from './conversation/typing.ts';
import type { Writing, Writings } from './conversation/writing.ts';
import type { Shipping, Shippings } from './sending/shipping.ts';
import { Icon } from './list/icons.tsx';
import type { IconName } from './list/icons.tsx';
import { List } from './list/List.tsx';
import type { ListModel, Lists } from './list/model.ts';
import { initials } from './list/text.ts';
import type { PanelKind } from './panel/Panel.tsx';
import { watch } from './notifications.ts';
import type { Choices } from './notifications.ts';
import { unreadText } from './unread.ts';

/** The state in words, its tone in app.css, and what tells it from a connected one without color. */
function describe({
  status,
  online,
}: AccountView): [label: string, tone: string, sign?: IconName] {
  switch (status) {
    case 'connecting':
      return ['Conectando', 'waiting', 'clock'];
    case 'connected':
      // The runtime answers, but its own connection is not open.
      return online
        ? ['Conectada', 'good']
        : ['Sem WhatsApp', 'waiting', 'alert'];
    case 'offline':
      return ['Desconectada', 'bad', 'close'];
    case 'wrong-account':
      return ['Conta errada', 'bad', 'blocked'];
  }
}

/** How many chats are unread, in the mark and in words. Nothing at zero. */
function countOf({ status, unread }: AccountView): [string, string] | null {
  if (status !== 'connected' || unread?.count === 0) return null;
  // A connected account's count can still not be known.
  if (!unread) return ['?', 'conversas não lidas: não se sabe'];
  const count = unreadText(unread);
  return [
    count,
    count === '1' ? '1 conversa não lida' : `${count} conversas não lidas`,
  ];
}

/** As many as the theme has colors for. */
const accountColors = 6;

/** One account in the bar: its initials. All the rest is in its name and in the hint. */
function Account({
  account,
  index,
  current,
  onChoose,
}: {
  account: AccountView;
  /** Its place in the accounts file, which gives its color. */
  index: number;
  current: boolean;
  onChoose: () => void;
}) {
  const [state, tone, sign] = describe(account);
  const count = countOf(account);
  const words = [account.name, state, count?.[1]].filter(Boolean).join(', ');
  return (
    <button
      type="button"
      className="account"
      // Also its name: what is drawn inside is hidden, so nothing is said twice.
      title={words}
      aria-current={current}
      onClick={onChoose}
    >
      <span
        className={`tile account-${index % accountColors}`}
        aria-hidden="true"
      >
        {initials(account.name) || account.account.slice(-2)}
        {count && <span className="unread">{count[0]}</span>}
        <span className={`sign ${tone}`}>{sign && <Icon name={sign} />}</span>
      </span>
    </button>
  );
}

function Details({ account }: { account: AccountView }) {
  const { reason } = account;
  const [state, tone] = describe(account);
  return (
    <main className="details">
      <h1>{account.name}</h1>
      {reason && (
        <p className="reason" role="status">
          {reason}
        </p>
      )}
      {account.command && (
        <pre className="command">
          <code>{account.command}</code>
        </pre>
      )}
      <dl>
        <dt>Estado</dt>
        <dd>
          <span className={`state ${tone}`}>{state}</span>
        </dd>
        <dt>Número esperado</dt>
        <dd>+{account.account}</dd>
        <dt>Runtime</dt>
        <dd>{account.host ?? 'Neste computador'}</dd>
        <dt>Conversas não lidas</dt>
        <dd>{account.unread ? unreadText(account.unread) : 'Não se sabe'}</dd>
      </dl>
    </main>
  );
}

/**
 * Gives the text box the keyboard, to continue a kept draft from its end. The order matters:
 * in some WebKits, moving the caret of a box that has no keyboard takes it. Files that wait in
 * the chat cover the box, and get the keyboard instead.
 */
function write(box: HTMLTextAreaElement): void {
  if (box.closest('[inert]'))
    return giveBack(box.closest<HTMLElement>('.conversation')!);
  box.focus();
  box.setSelectionRange(box.value.length, box.value.length);
}

/** As in app.css: only one pane fits. */
const narrow = matchMedia('(max-width: 760px)');
const onNarrow = (listener: () => void): (() => void) => {
  narrow.addEventListener('change', listener);
  return () => narrow.removeEventListener('change', listener);
};

/** Over everything, also an open photo. */
const showAbove = (notice: HTMLElement | null): void => notice?.showPopover();

/** The list and the conversation. In a narrow window, only one of them is on screen. */
function Chats({
  account,
  model,
  writing,
  shipping,
  clicked,
  doing,
}: {
  account: AccountView;
  model: ListModel;
  writing: Writing;
  shipping: Shipping;
  /** Starts at the conversation, which came from a notification. */
  clicked: boolean;
  doing: Doing;
}) {
  const opened = useSyncExternalStore(model.subscribe, model.openedSnapshot);
  const [reading, setReading] = useState(clicked);
  const [panel, setPanel] = useState<PanelKind | null>(null);
  const onePane = useSyncExternalStore(onNarrow, () => narrow.matches);
  const rows = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  // Coming back to an account whose conversation stayed open is like opening it.
  useLayoutEffect(() => {
    // With one pane, the list is on screen, and a hidden box must not take the keyboard.
    if (box.current && (clicked || !narrow.matches)) write(box.current);
    // Only as it appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const shown = reading || !onePane;
  const [number, jid] = [account.account, opened?.jid];
  useEffect(
    () => (shown && jid ? watch(number, jid) : undefined),
    [shown, number, jid],
  );
  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (box.current) typeInto(box.current, event);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shown]);
  // Drawn at once, because a pane that is not on screen cannot take the keyboard.
  const showList = useCallback(() => flushSync(() => setReading(false)), []);
  return (
    <div className={reading ? 'chats reading' : 'chats'}>
      <List
        account={account}
        model={model}
        writing={writing}
        doing={doing}
        box={rows}
        onOpen={() => {
          // The chosen chat is drawn before it gets the keyboard, so what is typed from now
          // on is for it, and nothing typed before is.
          // Its panel could be over it.
          flushSync(() => {
            setReading(true);
            setPanel(null);
          });
          if (box.current) write(box.current);
          else back.current?.focus();
        }}
        onSearch={showList}
      />
      <main className="reading-pane">
        <button
          ref={back}
          type="button"
          className="back"
          aria-label="Voltar"
          onClick={() => {
            showList();
            rows.current?.focus();
          }}
        >
          <Icon name="back" />
        </button>
        {opened ? (
          <Conversation
            account={account}
            jid={opened.jid}
            title={opened.title}
            messageId={opened.messageId}
            turn={opened.turn}
            shown={shown}
            people={model.people}
            writing={writing}
            shipping={shipping}
            doing={doing}
            box={box}
            panel={panel}
            onPanel={setPanel}
          />
        ) : (
          <p className="empty">Escolha uma conversa</p>
        )}
      </main>
      <LastWords doing={doing} />
    </div>
  );
}

/** What the last actions did. A problem stays until it is closed. */
function LastWords({ doing }: { doing: Doing }) {
  const word = useSyncExternalStore(doing.subscribe, doing.word);
  const problems = useSyncExternalStore(doing.subscribe, doing.problems);
  return (
    <div className="words">
      {problems.length > 0 && (
        <div className="word problem" role="alert">
          <div>
            {problems.map((text) => (
              <p key={text}>{text}</p>
            ))}
          </div>
          <button type="button" onClick={doing.dismiss}>
            Fechar
          </button>
        </div>
      )}
      {word && (
        <p className="word" role="status">
          {word}
        </p>
      )}
    </div>
  );
}

export function App({
  accounts,
  lists,
  choices,
  writings,
  shippings,
  doings,
  closing,
}: {
  accounts: Accounts;
  lists: Lists;
  choices: Choices;
  writings: Writings;
  shippings: Shippings;
  doings: Doings;
  closing: Closing;
}) {
  const views = useSyncExternalStore(accounts.subscribe, accounts.snapshot);
  const choice = useSyncExternalStore(choices.subscribe, choices.snapshot);
  const current =
    views.find((view) => view.account === choice.account) ?? views[0];
  const asked = useSyncExternalStore(closing.subscribe, closing.snapshot);
  if (!current) return null;
  const model = lists.of(current.account);
  return (
    <div className="layout">
      <nav className="accounts" aria-label="Contas">
        {views.map((view, index) => (
          <Account
            key={view.account}
            account={view}
            index={index}
            current={view === current}
            onChoose={() => choices.choose(view.account)}
          />
        ))}
      </nav>
      {/* An open conversation stays, and says itself why the account is down. */}
      {current.status === 'connected' || model.opened ? (
        <Chats
          key={`${current.account} ${choice.clicks}`}
          clicked={choice.clicked}
          account={current}
          model={model}
          writing={writings.of(current.account)}
          shipping={shippings.of(current.account)}
          doing={doings.of(current.account)}
        />
      ) : (
        <Details account={current} />
      )}
      {asked && (
        <p className="closing" popover="manual" ref={showAbove} role="alert">
          Ainda há uma ação a caminho. Feche de novo para sair assim mesmo.
        </p>
      )}
    </div>
  );
}

/** Nothing can be shown without the accounts file. */
export function Problem({ reason }: { reason: string }) {
  return (
    <main className="details">
      <h1>Nenhuma conta aberta</h1>
      <p className="reason" role="alert">
        {reason}
      </p>
    </main>
  );
}

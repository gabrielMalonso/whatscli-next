import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { describe, partOf } from './account.tsx';
import { AccountPicture } from './AccountPicture.tsx';
import type { Part } from './account.tsx';
import { allInWords, isOn, nameIn } from './accounts.ts';
import type { AccountView, Accounts } from './accounts.ts';
import type { Agents } from './agents/agents.ts';
import type { Field } from './agents/fields.ts';
import type { Act } from './agents/journal.ts';
import { Page as AgentsPage } from './agents/Page.tsx';
import type { Doing, Doings } from './actions/doing.ts';
import { Full } from './actions/Full.tsx';
import type { Markings } from './actions/marking.ts';
import type { Color } from './bridge.ts';
import type { Closing } from './closing.ts';
import { isLid } from './conversation/address.ts';
import { Conversation } from './conversation/Conversation.tsx';
import { giveBack, typeInto } from './conversation/typing.ts';
import type { Writings } from './conversation/writing.ts';
import { Finder } from './finder/Finder.tsx';
import type { Action } from './finder/finding.ts';
import type { Forwardings } from './forward/forwarding.ts';
import { Fix, Off } from './managing/Off.tsx';
import type { Mutes } from './muting/mutes.ts';
import { recordings } from './recording/all.ts';
import type { Snoozes } from './snoozing/snoozes.ts';
import type { Shippings } from './sending/shipping.ts';
import { covered as isCovered } from './keyboard.ts';
import { Icon } from './list/icons.tsx';
import { List } from './list/List.tsx';
import { Welcome } from './list/Welcome.tsx';
import { AllChats } from './list/all.ts';
import type { Lists } from './list/lists.ts';
import type { ListModel } from './list/model.ts';
import { wayTo } from './list/way.ts';
import type { Way } from './list/way.ts';
import type { PanelKind } from './panel/Panel.tsx';
import { Settings } from './settings/Settings.tsx';
import { colorOf } from './settings/preferences.ts';
import { sounding } from './settings/Sounds.tsx';
import type { Preferences } from './settings/preferences.ts';
import { Tint, tinted } from './tint.tsx';
import { everyAccount, watch } from './notifications.ts';
import type { Choices } from './notifications.ts';
import { unreadIn, unreadInWords, unreadText } from './unread.ts';
import { Visits } from './visits.ts';

/** How many chats are unread, in the mark and in words. Nothing at zero. */
function countOf({ status, unread }: AccountView): [string, string] | null {
  if (status !== 'connected' || unread?.count === 0) return null;
  // A connected account's count can still not be known.
  if (!unread) return ['?', 'conversas não lidas: não se sabe'];
  return [unreadText(unread), unreadInWords(unread)];
}

/** Every account in one list. Its count is only of those that say theirs. */
function Everything({
  views,
  color,
  current,
  onChoose,
}: {
  views: readonly AccountView[];
  color: Color;
  current: boolean;
  onChoose: () => void;
}) {
  const unread = unreadIn(views);
  return (
    <button
      type="button"
      className="account"
      title={allInWords(views)}
      aria-current={current}
      onClick={onChoose}
    >
      <span {...tinted(color, 'tile account-all')} aria-hidden="true">
        <Icon name="all" />
        {unread.count > 0 && (
          <span className="unread">{unreadText(unread)}</span>
        )}
      </span>
    </button>
  );
}

/** One account in the bar: its picture or initials. All the rest is in its name and in the hint. */
function Account({
  account,
  called,
  color,
  current,
  onChoose,
}: {
  account: AccountView;
  called: string;
  color: Color;
  current: boolean;
  onChoose: () => void;
}) {
  const [state, tone, sign] = describe(account);
  const count = countOf(account);
  const words = [called, state, count?.[1]].filter(Boolean).join(', ');
  return (
    <button
      type="button"
      className={isOn(account) ? 'account' : 'account faded'}
      // Also its name: what is drawn inside is hidden, so nothing is said twice.
      title={words}
      aria-current={current}
      onClick={onChoose}
    >
      <span {...tinted(color, 'tile')} aria-hidden="true">
        <AccountPicture account={account} />
        {count && <span className="unread">{count[0]}</span>}
        {isOn(account) && (
          <span className={`sign ${tone}`}>{sign && <Icon name={sign} />}</span>
        )}
      </span>
    </button>
  );
}

/** What agents did, in every account. A mark says that something of it needs the person. */
function Robot({
  agents,
  current,
  onChoose,
}: {
  agents: Agents;
  current: boolean;
  onChoose: () => void;
}) {
  const needed = useSyncExternalStore(agents.subscribe, agents.needsYou);
  return (
    <button
      type="button"
      className="account only-icon"
      title={needed ? 'Agentes, algo precisa de você' : 'Agentes'}
      aria-current={current}
      // As the settings: the keyboard goes back to where it was.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onChoose}
    >
      <span className="robot" aria-hidden="true">
        <Icon name="agent" />
        {needed && <i />}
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
      <Fix account={account} />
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
 * in some WebKits, moving the caret of a box that has no keyboard takes it.
 */
function write(box: HTMLTextAreaElement): void {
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

/** Ctrl+Tab, also on a Mac: the chat before this one, also of another account. */
function Before({
  visits,
  parts,
  onChat,
  onOther,
}: {
  visits: Visits;
  parts: readonly Part[];
  onChat: Choices['open'];
  /** For a chat of an account that is not on screen. */
  onOther: Choices['open'];
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const { key, ctrlKey, shiftKey, altKey, metaKey } = event;
      if (key !== 'Tab' || !ctrlKey || shiftKey || altKey || metaKey) return;
      event.preventDefault();
      const { before } = visits;
      if (!before || event.repeat || isCovered()) return;
      const { account, jid, title } = before;
      const here = parts.some((part) => part.account.account === account);
      (here ? onChat : onOther)(account, jid, title);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [visits, parts, onChat, onOther]);
  return null;
}

/** The list and the conversation. In a narrow window, only one of them is on screen. */
function Chats({
  parts,
  model,
  finder,
  places,
  clicked,
  covered,
  signed,
  visits,
  onOther,
  onKey,
  onBack,
}: {
  /** One account, or all of them for the list of all. */
  parts: readonly Part[];
  model: ListModel | AllChats;
  /** What the search window reads from, and where else it leads. */
  finder: AllChats;
  places: readonly Action[];
  /** Starts at the conversation, which came from a notification. */
  clicked: boolean;
  /** The settings, or the page of the agents, are over it. */
  covered: boolean;
  /** The conversation says of which account it is. */
  signed: boolean;
  visits: Visits;
  onOther: Choices['open'];
  /** Goes to where the key of Groq is kept. Always the same function. */
  onKey: () => void;
  /** Goes back to the page of the agents, which the chat came from: then no list is beside it. */
  onBack: (() => void) | null;
}) {
  const opened = useSyncExternalStore(model.subscribe, model.openedSnapshot);
  const [seen, setSeen] = useState<{ opened: typeof opened; way: Way | null }>({
    opened,
    way: null,
  });
  // As the list is now: a chat that came back from being put off has already left its top.
  if (seen.opened !== opened)
    setSeen({
      opened,
      way: seen.opened && opened && wayTo(model.items, seen.opened, opened),
    });
  const [reading, setReading] = useState(clicked);
  const [panel, setPanel] = useState<PanelKind | null>(null);
  const isNarrow = useSyncExternalStore(onNarrow, () => narrow.matches);
  const onePane = isNarrow || onBack !== null;
  const rows = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const openFinder = useRef<() => void>(null);
  // Coming back to an account whose conversation stayed open is like opening it.
  useLayoutEffect(() => {
    // With one pane, the list is on screen, and a hidden box must not take the keyboard.
    if (box.current && (clicked || !narrow.matches)) write(box.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Only as it appears.
  }, []);
  const shown = (reading || !onePane) && !covered;
  // The open chat stays with the account it is in, and so does all that is done there.
  const part = partOf(parts, opened);
  const [number, jid] = [part?.account.account, opened?.jid];
  /** What comes to the chat names the LID, once the person has one. */
  const place = opened?.jids.find(isLid) ?? jid;
  const title = opened?.title ?? '';
  useEffect(
    () => (shown && number && place ? watch(number, place) : undefined),
    [shown, number, place],
  );
  useEffect(
    () =>
      shown && number && jid
        ? visits.enter({ account: number, jid, title })
        : undefined,
    [visits, shown, number, jid, title],
  );
  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (box.current) typeInto(box.current, event);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shown]);
  const showChat = () => {
    // The chosen chat is drawn before it gets the keyboard, so what is typed from now
    // on is for it, and nothing typed before is.
    // Its panel could be over it.
    flushSync(() => {
      setReading(true);
      setPanel(null);
    });
    if (box.current) write(box.current);
    else back.current?.focus();
  };
  const toList = () => {
    if (onBack) return onBack();
    // Drawn at once, because a pane that is not on screen cannot take the keyboard.
    flushSync(() => setReading(false));
    rows.current?.focus();
  };
  const goTo = (
    account: string,
    ...chat: Parameters<ListModel['openChat']>
  ) => {
    if (model instanceof AllChats) model.openChat(account, ...chat);
    else model.openChat(...chat);
    showChat();
  };
  return (
    <div
      className={['chats', reading && 'reading', onBack && 'alone']
        .filter(Boolean)
        .join(' ')}
    >
      <List
        parts={parts}
        model={model}
        box={rows}
        onOpen={showChat}
        onSearch={() => openFinder.current?.()}
      />
      <main className="reading-pane">
        <button
          ref={back}
          type="button"
          className={
            opened && panel ? 'back only-icon with-panel' : 'back only-icon'
          }
          aria-label={onBack ? 'Voltar aos agentes' : 'Voltar'}
          onClick={toList}
        >
          <Icon name="back" />
        </button>
        {opened && part ? (
          <Tint color={part.color}>
            <Conversation
              account={part.account}
              whose={signed ? part : null}
              jid={opened.jid}
              title={opened.title}
              messageId={opened.messageId}
              turn={opened.turn}
              way={seen.way}
              shown={shown}
              left={onePane && !reading}
              list={part.model}
              people={part.model.people}
              writing={part.writing}
              shipping={part.shipping}
              doing={part.doing}
              marking={part.marking}
              forwarding={part.forwarding}
              box={box}
              panel={panel}
              onPanel={setPanel}
              onKey={onKey}
              onChat={(jid) => goTo(part.account.account, jid)}
            />
          </Tint>
        ) : (
          <Welcome parts={parts} model={model} onOpen={showChat} />
        )}
      </main>
      <Finder
        opener={openFinder}
        parts={parts}
        model={model}
        finder={finder}
        places={places}
        onChat={goTo}
        onList={onBack ? null : toList}
      />
      <Before
        visits={visits}
        parts={parts}
        onChat={(account, jid, title) => goTo(account, jid, null, title)}
        onOther={onOther}
      />
      <div className="words">
        {parts.map(({ account, color, called, doing }) => (
          <Tint key={account.account} color={color}>
            <LastWords doing={doing} name={parts.length > 1 ? called : null} />
          </Tint>
        ))}
      </div>
    </div>
  );
}

/** What the last actions did. A problem stays until it is closed. */
function LastWords({ doing, name }: { doing: Doing; name: string | null }) {
  const word = useSyncExternalStore(doing.subscribe, doing.word);
  const full = useSyncExternalStore(doing.subscribe, doing.full);
  const undo = useSyncExternalStore(doing.subscribe, doing.undo);
  const problems = useSyncExternalStore(doing.subscribe, doing.problems);
  const said = (text: string) => (name === null ? text : `${name}: ${text}`);
  return (
    <>
      {full && <Full said={said} onClose={doing.closeFull} />}
      {problems.length > 0 && (
        <div className="word problem" role="alert">
          <div>
            {problems.map((text) => (
              <p key={text}>{said(text)}</p>
            ))}
          </div>
          <button type="button" onClick={doing.dismiss}>
            Fechar
          </button>
        </div>
      )}
      {word && (
        <div className="word">
          <p role="status">{said(word)}</p>
          {undo && (
            <button type="button" onClick={undo}>
              Desfazer
            </button>
          )}
        </div>
      )}
    </>
  );
}

/**
 * Opens and closes the settings and the page of the agents, and gives the keyboard back to where
 * it was. `over` is whether one of them is over the chats.
 */
function useOver(choices: Choices, over: boolean) {
  const place = useRef<HTMLDivElement>(null);
  const before = useRef<Element | null>(null);
  const onSettings = useCallback(
    (open: boolean, section: string | null = null) => {
      if (open) before.current = document.activeElement;
      choices.showSettings(open, section);
    },
    [choices],
  );
  const onClose = useCallback(() => onSettings(false), [onSettings]);
  const onAgents = useCallback(
    (open: boolean) => {
      if (open) before.current = document.activeElement;
      choices.showAgents(open);
    },
    [choices],
  );
  const onAgentsClose = useCallback(() => onAgents(false), [onAgents]);
  const onKey = useCallback(() => onSettings(true, sounding), [onSettings]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== ',' || !(event.metaKey || event.ctrlKey)) return;
      if (event.shiftKey || event.altKey) return;
      event.preventDefault();
      // What is open over the window comes first, also the settings themselves.
      if (!document.querySelector('dialog[open]:not(.agents), .menu'))
        onSettings(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onSettings]);
  const covered = useRef(false);
  // Not as the settings go: React then gives the keyboard back to what had it, the button.
  useLayoutEffect(() => {
    const opened = covered.current;
    covered.current = over;
    const behind = place.current;
    // Another account that was chosen gave the keyboard to its own chat.
    if (over || !opened || !behind) return;
    if (behind.contains(document.activeElement)) return;
    const last = before.current;
    if (last instanceof HTMLElement && behind.contains(last))
      return last.focus({ preventScroll: true });
    // It was in the bar, or nowhere.
    const conversation = behind.querySelector<HTMLElement>('.conversation');
    if (conversation) giveBack(conversation);
    if (!behind.contains(document.activeElement))
      behind.querySelector<HTMLElement>('.rows')?.focus();
  }, [over]);
  return { place, onSettings, onClose, onKey, onAgents, onAgentsClose };
}

export function App({
  accounts,
  agents,
  lists,
  choices,
  writings,
  shippings,
  doings,
  markings,
  forwardings,
  mutes,
  preferences,
  snoozes,
  closing,
  onAdd,
}: {
  accounts: Accounts;
  agents: Agents;
  lists: Lists;
  choices: Choices;
  writings: Writings;
  shippings: Shippings;
  doings: Doings;
  markings: Markings;
  forwardings: Forwardings;
  mutes: Mutes;
  preferences: Preferences;
  snoozes: Snoozes;
  closing: Closing;
  onAdd: () => void;
}) {
  const views = useSyncExternalStore(accounts.subscribe, accounts.snapshot);
  const choice = useSyncExternalStore(choices.subscribe, choices.snapshot);
  const asked = useSyncExternalStore(closing.subscribe, closing.snapshot);
  const [visits] = useState(() => new Visits());
  const values = useSyncExternalStore(
    preferences.subscribe,
    preferences.snapshot,
  );
  const { settings } = choice;
  /** The page of the agents, or a chat that was opened from it. */
  const amongAgents = choice.agents !== null;
  const covered = settings || choice.agents === 'page';
  const { place, onSettings, onClose, onKey, onAgents, onAgentsClose } =
    useOver(choices, covered);
  useEffect(() => {
    if (!amongAgents) agents.close();
  }, [agents, amongAgents]);
  const active = views.filter(isOn);
  const several = active.length > 1;
  const all = several && choice.account === everyAccount;
  const current =
    views.find((view) => view.account === choice.account) ??
    active[0] ??
    views[0];
  const color =
    all || !current ? values.color : colorOf(values, views, current);
  // Before the screen is drawn again, so that no account shows for a moment in another's color.
  useLayoutEffect(
    () =>
      document.documentElement.style.setProperty(
        '--main',
        `var(--choice-${color})`,
      ),
    [color],
  );
  if (!current)
    return (
      <main className="details turned-off">
        <h1>Nenhuma conta</h1>
        <button type="button" className="go" onClick={onAdd}>
          Adicionar conta
        </button>
      </main>
    );
  const everything = all
    ? lists.all(active.map(({ account }) => account))
    : null;
  const partFor = (account: AccountView): Part => ({
    account,
    color: colorOf(values, views, account),
    called: nameIn(views, account),
    model: everything?.of(account.account) ?? lists.of(account.account),
    writing: writings.of(account.account),
    shipping: shippings.of(account.account),
    doing: doings.of(account.account),
    marking: markings.of(account.account),
    forwarding: forwardings.of(account.account),
    mutes,
    snoozes,
  });
  const parts = all ? active.map(partFor) : [partFor(current)];
  const model = everything ?? parts[0]!.model;
  const finder = lists.finder(parts.map(({ account }) => account.account));
  const goTo = (account: string) => {
    flushSync(() => choices.choose(account));
    // What had it can be gone with the list that was there.
    if (document.activeElement === document.body)
      document.querySelector<HTMLElement>('#chats')?.focus();
  };
  const openAct = ({ account, jid }: Field, act: Act | null) => {
    const desk = agents.of(account)!;
    const told = act && desk.toldOf(act);
    choices.openFromAgents(
      account,
      // WhatsApp can have it under the other address of the person.
      told?.jid ?? act?.jid ?? jid,
      told?.stored ? act!.messageId : null,
      desk.nameOf(jid),
    );
  };
  const places: Action[] = [
    ...(several && !all
      ? [
          {
            icon: 'all' as const,
            label: 'Todas as contas',
            run: () => goTo(everyAccount),
          },
        ]
      : []),
    ...active
      .filter((view) => all || view !== current)
      .map((view) => ({
        icon: 'chat' as const,
        label: nameIn(views, view),
        run: () => goTo(view.account),
      })),
    { icon: 'agent', label: 'Agentes', run: () => onAgents(true) },
    { icon: 'gear', label: 'Configurações', run: () => onSettings(true) },
  ];
  return (
    <div className="layout">
      <nav className="accounts" aria-label="Contas">
        {several && (
          <Everything
            views={active}
            color={values.color}
            current={all && !settings && !amongAgents}
            onChoose={() => choices.choose(everyAccount)}
          />
        )}
        {views.map((view) => (
          <Account
            key={view.account}
            account={view}
            called={nameIn(views, view)}
            color={colorOf(values, views, view)}
            current={!all && !settings && !amongAgents && view === current}
            onChoose={() => choices.choose(view.account)}
          />
        ))}
        <Robot
          agents={agents}
          current={amongAgents && !settings}
          // From a chat that was opened there, it goes back.
          onChoose={() => onAgents(settings || choice.agents !== 'page')}
        />
        <button
          type="button"
          className="account only-icon"
          title="Adicionar conta"
          onClick={onAdd}
        >
          <Icon name="plus" />
        </button>
        <button
          type="button"
          className="account gear only-icon"
          title="Configurações"
          aria-current={settings}
          // The keyboard stays where it was, to go back there.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onSettings(!settings)}
        >
          <Icon name="gear" />
        </button>
      </nav>
      <div ref={place} className="place" inert={covered}>
        {/* An open conversation stays, and says itself why the account is down. */}
        {!all && !isOn(current) ? (
          <Off part={parts[0]!} />
        ) : all || current.status === 'connected' || model.opened ? (
          <Chats
            key={`${all ? everyAccount : current.account} ${choice.clicks}`}
            clicked={choice.clicked}
            parts={parts}
            model={model}
            finder={finder}
            places={places}
            covered={covered}
            signed={all || (several && amongAgents)}
            visits={visits}
            onOther={choices.open}
            onKey={onKey}
            onBack={choice.agents === 'chat' ? () => onAgents(true) : null}
          />
        ) : (
          <>
            <Details account={current} />
            {/* Its account has nothing to show, but there are the others. */}
            <Finder
              parts={parts}
              model={model}
              finder={finder}
              places={places}
              onChat={(account, ...chat) => {
                parts[0]!.model.openChat(...chat);
                goTo(account);
              }}
              onList={null}
            />
            <Before
              visits={visits}
              parts={parts}
              onChat={choices.open}
              onOther={choices.open}
            />
          </>
        )}
      </div>
      {choice.agents === 'page' && !settings && (
        <AgentsPage
          agents={agents}
          parts={views.map((account) => ({
            account,
            color: colorOf(values, views, account),
            called: nameIn(views, account),
          }))}
          onOpen={openAct}
          onClose={onAgentsClose}
        />
      )}
      {settings && (
        <Settings
          preferences={preferences}
          mutes={mutes}
          views={views}
          lists={lists}
          section={choice.section}
          onAdd={onAdd}
          onClose={onClose}
        />
      )}
      {asked && (
        <p className="closing" popover="manual" ref={showAbove} role="alert">
          {recordings.holds() || shippings.holds()
            ? 'Há um áudio que não foi enviado. Feche de novo para sair sem ele.'
            : 'Ainda há uma ação a caminho. Feche de novo para sair assim mesmo.'}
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

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { describe, partOf } from './account.tsx';
import type { Part } from './account.tsx';
import { AccountPicture } from './AccountPicture.tsx';
import { isOn, nameIn } from './accounts.ts';
import type { AccountView, Accounts } from './accounts.ts';
import type { Agents } from './agents/agents.ts';
import type { Field } from './agents/fields.ts';
import type { Act } from './agents/journal.ts';
import { Page as AgentsPage } from './agents/Page.tsx';
import type { Doing, Doings } from './actions/doing.ts';
import type { Markings } from './actions/marking.ts';
import { Asking } from './asking/Asking.tsx';
import { BarAccounts } from './bar/BarAccounts.tsx';
import { Everything } from './bar/Everything.tsx';
import type { Order } from './bar/order.ts';
import { useSide } from './bar/side.ts';
import { Tools } from './bar/Tools.tsx';
import { isLid } from './conversation/address.ts';
import { Conversation } from './conversation/Conversation.tsx';
import { giveBack, typeInto } from './conversation/typing.ts';
import type { Writings } from './conversation/writing.ts';
import { Finder } from './finder/Finder.tsx';
import type { Action } from './finder/finding.ts';
import type { Forwardings } from './forward/forwarding.ts';
import { First } from './managing/First.tsx';
import { Fix, Off } from './managing/Off.tsx';
import { Out } from './managing/Out.tsx';
import { NowPlaying } from './media/NowPlaying.tsx';
import type { Mutes } from './muting/mutes.ts';
import { usePreferences } from './settings/context.ts';
import type { Snoozes } from './snoozing/snoozes.ts';
import type { Shippings } from './sending/shipping.ts';
import { covered as isCovered } from './keyboard.ts';
import { Icon } from './list/icons.tsx';
import { List } from './list/List.tsx';
import { Welcome } from './list/Welcome.tsx';
import { AllChats } from './list/all.ts';
import type { Lists } from './list/lists.ts';
import type { ListModel } from './list/model.ts';
import { formatPhone } from './list/text.ts';
import { wayTo } from './list/way.ts';
import type { Way } from './list/way.ts';
import type { PanelKind } from './panel/Panel.tsx';
import { Settings } from './settings/Settings.tsx';
import { colorOf } from './settings/preferences.ts';
import { sounding } from './settings/Sounds.tsx';
import { Tint, tinted } from './tint.tsx';
import { Toaster } from './toasts/Toaster.tsx';
import type { Toasts } from './toasts/toasts.ts';
import { everyAccount, watch } from './notifications.ts';
import type { Choices } from './notifications.ts';
import { Visits } from './visits.ts';

/** For the person to run: the app only copies it. */
function Command({ text }: { text: string }) {
  const code = useRef<HTMLElement>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const over = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(over);
  }, [copied]);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setCopied(true),
      // Chosen, for the keyboard to copy it.
      () => getSelection()?.selectAllChildren(code.current!),
    );
  return (
    <div className="command">
      <code ref={code}>{text}</code>
      <button
        type="button"
        className="only-icon"
        aria-label="Copiar o comando"
        title="Copiar"
        onClick={() => void copy()}
      >
        <Icon name={copied ? 'sent' : 'copy'} />
      </button>
      <span className="told" role="status">
        {copied && 'Copiado'}
      </span>
    </div>
  );
}

/** In place of the chats of an account that is not connected: which one, why, and what to do. */
function Details({ part: { account, color } }: { part: Part }) {
  const [state, tone, sign] = describe(account);
  return (
    <main className="details stopped">
      <span {...tinted(color, 'tile')} aria-hidden="true">
        <AccountPicture account={account} />
        <span className={`sign ${tone}`}>{sign && <Icon name={sign} />}</span>
      </span>
      <h1>{account.name}</h1>
      <p className="which">
        {/* Another number is there. */}
        {account.status === 'wrong-account' && 'Esperado: '}
        {formatPhone(`+${account.account}`)},{' '}
        {account.host ? `em ${account.host}` : 'neste computador'}
      </p>
      <p className="reason" role="status">
        {account.reason ?? state}
      </p>
      {account.command && (
        <Command key={account.command} text={account.command} />
      )}
      <Fix account={account} />
    </main>
  );
}

/** An account with no chats to show: the place of the list has only its name. */
function Without({
  tabbed,
  part,
  children,
}: {
  tabbed: boolean;
  part: Part;
  children: ReactNode;
}) {
  return (
    <div className="chats without">
      <div className="list">
        <header>
          <h1>{tabbed ? 'Conversas' : part.account.name}</h1>
        </header>
      </div>
      {children}
    </div>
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

/** Only one pane fits: `.one-pane` in app.css. agents.css, settings.css and toasts.css repeat the width. */
const narrow = matchMedia('(max-width: 760px)');
const onNarrow = (listener: () => void): (() => void) => {
  narrow.addEventListener('change', listener);
  return () => narrow.removeEventListener('change', listener);
};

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
  tabbed,
  model,
  finder,
  places,
  clicked,
  covered,
  signed,
  visits,
  playingIn,
  onOther,
  onMessage,
  onKey,
  onBack,
  onElsewhere,
  onAlone,
}: {
  /** One account, or all of them for the list of all. */
  parts: readonly Part[];
  /** The accounts are over the list. */
  tabbed: boolean;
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
  /** The account of an audio that plays, on screen or not. */
  playingIn: (account: string) => Part | null;
  onOther: Choices['open'];
  /** The same for one message. */
  onMessage: Choices['openAt'];
  /** Goes to where the key of Groq is kept. Always the same function. */
  onKey: () => void;
  /** Goes back to the window of the agents, which the chat came from. */
  onBack: (() => void) | null;
  /** The chat that came from there is no longer the open one. Always the same function. */
  onElsewhere: () => void;
  /** Whether the conversation has all of the window, without the list. Always the same function. */
  onAlone: (alone: boolean) => void;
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
  const onePane = useSyncExternalStore(onNarrow, () => narrow.matches);
  // Before the list is drawn in the place of the chat, so that nothing moves once it is there.
  const aside = onePane && !reading && onBack === null;
  useLayoutEffect(() => model.setAside(aside), [model, aside]);
  const alone = onePane && (reading || onBack !== null);
  useLayoutEffect(() => {
    onAlone(alone);
    return () => onAlone(false);
  }, [alone, onAlone]);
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
  const [first] = useState(opened);
  const isFirst =
    !!first &&
    !!opened?.jids.includes(first.jid) &&
    partOf(parts, first) === partOf(parts, opened);
  const wentElsewhere = onBack !== null && !isFirst;
  useEffect(() => {
    if (wentElsewhere) onElsewhere();
  }, [wentElsewhere, onElsewhere]);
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
  const inList = !onePane || !(reading || onBack);
  const nowPlaying = !covered && (
    <NowPlaying
      partOf={playingIn}
      here={parts.length > 1 ? null : parts[0]!.account.account}
      at={inList ? 'list' : 'chat'}
      onGo={(account, { jid, id }) => {
        const here = parts.some((part) => part.account.account === account);
        (here ? goTo : onMessage)(account, jid, id!);
      }}
    />
  );
  return (
    <div
      className={[
        'chats',
        (reading || onBack) && 'reading',
        onePane && 'one-pane',
        onBack && 'leads-back',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      <List
        parts={parts}
        tabbed={tabbed}
        model={model}
        box={rows}
        onOpen={showChat}
        onSearch={() => openFinder.current?.()}
      />
      {inList && nowPlaying}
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
              part={part}
              whose={signed ? part : null}
              jid={opened.jid}
              title={opened.title}
              messageId={opened.messageId}
              turn={opened.turn}
              way={seen.way}
              shown={shown}
              left={onePane && !reading}
              box={box}
              panel={panel}
              onPanel={setPanel}
              under={!inList && nowPlaying}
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
      {parts.map(({ account, color, called, doing }) => (
        <Tint key={account.account} color={color}>
          <NoRoom doing={doing} name={parts.length > 1 ? called : null} />
        </Tint>
      ))}
    </div>
  );
}

/**
 * Why a chat was not pinned, as WhatsApp says it, with the name of the account when there are
 * others. Nothing was unpinned to make room.
 */
function NoRoom({ doing, name }: { doing: Doing; name: string | null }) {
  const full = useSyncExternalStore(doing.subscribe, doing.full);
  const text = 'Você pode fixar até 3 conversas';
  return (
    full && (
      <Asking
        title={name === null ? text : `${name}: ${text}`}
        cancel="OK"
        careful
        onClose={doing.closeFull}
      />
    )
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
      if (!document.querySelector('dialog[open]:not(:has(> .agents)), .menu'))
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
  snoozes,
  toasts,
  order,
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
  snoozes: Snoozes;
  toasts: Toasts;
  order: Order;
  onAdd: () => void;
}) {
  const views = useSyncExternalStore(accounts.subscribe, accounts.snapshot);
  const choice = useSyncExternalStore(choices.subscribe, choices.snapshot);
  const [visits] = useState(() => new Visits());
  const { values } = usePreferences();
  const { settings } = choice;
  /** The conversation is on screen, and not the list. */
  const [alone, setAlone] = useState(false);
  /** The page of the agents, or a chat that was opened from it. */
  const amongAgents = choice.agents !== null;
  const agentsPage = choice.agents === 'page' && !settings;
  const covered = settings || agentsPage;
  const { place, onSettings, onClose, onKey, onAgents, onAgentsClose } =
    useOver(choices, covered);
  useEffect(() => {
    if (!amongAgents) agents.close();
  }, [agents, amongAgents]);
  const active = views.filter(isOn);
  const several = active.length > 1;
  const all = several && choice.account === everyAccount;
  /** One account alone needs no way to it. */
  const tabbed = views.length > 1;
  const current =
    views.find((view) => view.account === choice.account) ??
    active[0] ??
    views[0];
  const side = useSide(
    [everyAccount, ...views.map(({ account }) => account)],
    all ? everyAccount : (current?.account ?? null),
  );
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
    return <First begins={!accounts.removed} onAdded={choices.choose} />;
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
  const playingIn = (number: string) => {
    const view = active.find(({ account }) => account === number);
    return view ? partFor(view) : null;
  };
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
  const showsChats =
    all ||
    (isOn(current) &&
      current.next !== 'relink' &&
      (current.status === 'connected' || !!model.opened));
  const nowPlaying = (
    <NowPlaying
      partOf={playingIn}
      here={several ? null : current.account}
      at="page"
      onGo={(account, { jid, id }) => choices.openAt(account, jid, id!)}
    />
  );
  return (
    <div
      className={['layout', tabbed && 'tabbed', alone && 'reading']
        .filter(Boolean)
        .join(' ')}
    >
      {tabbed && (
        <nav
          className="accounts"
          aria-label="Contas"
          inert={covered || alone}
          // A mouse whose wheel only goes up and down.
          onWheel={({ currentTarget, deltaX, deltaY, shiftKey }) => {
            if (!deltaX && !shiftKey) currentTarget.scrollLeft += deltaY;
          }}
        >
          {several && (
            <Everything
              views={active}
              color={values.color}
              current={all}
              onChoose={() => choices.choose(everyAccount)}
            />
          )}
          <BarAccounts
            views={views}
            values={values}
            current={all ? null : current}
            order={order}
            onChoose={choices.choose}
            // The first one is on screen until one is chosen, and another can be the first now.
            onArrange={() => {
              if (choice.account !== everyAccount)
                choices.stay(current.account);
            }}
          />
        </nav>
      )}
      <Tools
        agents={agents}
        inert={covered || alone}
        onSettings={() => onSettings(true)}
        onAgents={() => onAgents(true)}
      />
      <div
        ref={place}
        className="place"
        inert={covered}
        data-side={side.from}
        onAnimationEnd={side.onEnd}
      >
        {/* An open conversation stays, and says itself why the account is down. */}
        {!all && (!isOn(current) || current.next === 'relink') ? (
          <Without tabbed={tabbed} part={parts[0]!}>
            {isOn(current) ? (
              <Out key={current.account} part={parts[0]!} />
            ) : (
              <Off part={parts[0]!} />
            )}
          </Without>
        ) : showsChats ? (
          <Chats
            key={`${all ? everyAccount : current.account} ${choice.clicks}`}
            clicked={choice.clicked}
            parts={parts}
            tabbed={tabbed}
            model={model}
            finder={finder}
            places={places}
            covered={covered}
            signed={all || (several && amongAgents)}
            visits={visits}
            playingIn={playingIn}
            onOther={choices.open}
            onMessage={choices.openAt}
            onKey={onKey}
            // The arrow goes with the chat, and cannot have the keyboard again.
            onBack={
              choice.agents === 'chat' ? () => choices.showAgents(true) : null
            }
            onElsewhere={onAgentsClose}
            onAlone={setAlone}
          />
        ) : (
          <>
            <Without tabbed={tabbed} part={parts[0]!}>
              <Details part={parts[0]!} />
            </Without>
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
      {agentsPage && (
        <AgentsPage
          agents={agents}
          parts={views.map((account) => ({
            account,
            color: colorOf(values, views, account),
            called: nameIn(views, account),
          }))}
          playing={nowPlaying}
          onOpen={openAct}
          onClose={onAgentsClose}
        />
      )}
      {settings && (
        <Settings
          mutes={mutes}
          views={views}
          lists={lists}
          section={choice.section}
          onAdd={onAdd}
          onClose={onClose}
          playing={nowPlaying}
        />
      )}
      {!covered && !showsChats && nowPlaying}
      <Toaster toasts={toasts} parts={parts} />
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

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { Named, Part } from '../account.tsx';
import { call } from '../bridge.ts';
import { hue, noticeText } from '../list/text.ts';
import type { Way } from '../list/way.ts';
import { copyText } from '../actions/copy.ts';
import { sameEmoji } from '../actions/doing.ts';
import type { MenuPlace } from '../actions/Floating.tsx';
import { lookIn } from '../stickers/favoring.ts';
import { favoringOf } from '../stickers/favorites.ts';
import { ChoiceBar, Windows } from './Windows.tsx';
import { Editing } from '../editing/Editing.tsx';
import { PinnedBar } from '../pinning/PinnedBar.tsx';
import { ContactCard } from '../panel/Contact.tsx';
import { growSearch } from '../panel/moves.ts';
import { Panel } from '../panel/Panel.tsx';
import type { PanelKind } from '../panel/Panel.tsx';
import { savableOf, someoneOf } from '../panel/someone.ts';
import { SavingContact } from '../saving/SavingContact.tsx';
import type { Savable } from '../saving/SavingContact.tsx';
import { useActing } from './acting.ts';
import { Composer } from './Composer.tsx';
import { MediaScene } from '../media/Media.tsx';
import { Header, Strips } from './Header.tsx';
import { Histories } from './history.ts';
import type { History, Place } from './history.ts';
import { silent, trimmed } from './mentions.ts';
import { pinKey } from './message.ts';
import type { Item, Message } from './message.ts';
import { peopleOf } from './people.ts';
import { originals } from './quoted.ts';
import { useReading } from './reading.ts';
import { useSeen } from './seen.ts';
import { Row } from './Row.tsx';
import { Scroller } from './Scroller.tsx';
import type { Dates } from './Scroller.tsx';
import { LinkContext, PeopleContext, SharingContext } from './Text.tsx';
import { writable } from './address.ts';
import type { ChatAddress } from './address.ts';
import { clickedAround, giveBack, takeAway } from './typing.ts';
import { quotable } from './writing.ts';
import { recordings } from '../recording/all.ts';
import { player } from '../media/scene.tsx';
import type { OnFiles } from '../sending/Add.tsx';
import type { OnSticker } from '../stickers/StickerButton.tsx';
import { ShippingContext } from '../sending/Shipment.tsx';
import { useGiven } from '../sending/given.ts';
import { takesText } from '../sending/attached.ts';
import { whyNotNow } from '../sending/shipping.ts';
import type { Tray } from '../sending/shipping.ts';
import './conversation.css';

/** The width of each message of the drawing, and whose it is. */
const shapes: [part: string, side: string][] = [
  ['62%', ''],
  ['44%', 'joined'],
  ['55%', 'mine'],
  ['70%', ''],
  ['38%', 'mine'],
];

/** While the messages are read: their shape, and words only for who does not see it. */
const Waiting = () => (
  <div
    className="history waiting-messages pattern"
    role="status"
    aria-label="Carregando as mensagens…"
  >
    {shapes.map(([part, side]) => (
      <span
        key={part}
        className={side}
        style={{ '--part': part } as CSSProperties}
      />
    ))}
  </div>
);

type Props = {
  part: Part;
  /** Says the account in the header and by the text box, when others are in the same list. */
  whose: Named | null;
  /** The text box, for whoever opens the chat to give it the keyboard. */
  box: RefObject<HTMLTextAreaElement | null>;
  jid: string;
  /** What the list calls it, until its own name is read. */
  title: string;
  /** The message to open at, or null for the newest. */
  messageId: string | null;
  /** Whether it is on screen: in a narrow window the list can be instead. */
  shown: boolean;
  /** In a narrow window, the person went back to the list. */
  left: boolean;
  /** Changes when the same message is chosen again. */
  turn: number;
  /** Where it is in the list from the chat that was open, or null when none was. */
  way: Way | null;
  /** What is open beside it. */
  panel: PanelKind | null;
  onPanel: (panel: PanelKind | null) => void;
  /** What stands under the header: the audio of another place, without a list beside the chat. */
  under: ReactNode;
  /** Goes to where the key of Groq is kept. */
  onKey: () => void;
  /** Goes to another chat of the account. */
  onChat: (jid: string) => void;
};

const histories = new Histories(call);
/** In a file of its own, which comes with the first click on a date. */
const loadCalendar = () => import('../calendar/Calendar.tsx');
type OpenDates = Dates & {
  Calendar: Awaited<ReturnType<typeof loadCalendar>>['default'];
};

/** One chat. Seeing it reads it (`Seen`); it sends only what the person writes in it. */
export function Conversation({ jid, ...props }: Props) {
  const { account, model, doing } = props.part;
  const id = account.account;
  const history = histories.of(model.people, id, jid, props.whose !== null);
  return (
    <PeopleContext value={model.people}>
      <LinkContext value={doing}>
        <Open key={`${id} ${history.jid}`} {...props} history={history} />
      </LinkContext>
    </PeopleContext>
  );
}

function Open({
  part,
  whose,
  box,
  history,
  title: listed,
  messageId,
  turn,
  way,
  shown,
  left,
  panel,
  onPanel,
  under,
  onKey,
  onChat,
}: Omit<Props, 'jid'> & { history: History }) {
  const { account, writing, shipping, doing, marking, forwarding } = part;
  const { model: list } = part;
  const { people } = list;
  const id = account.account;
  const { jid } = history;
  const favoring = favoringOf(id, doing);
  const reading = useReading({
    account,
    history,
    people,
    writing,
    shipping,
    messageId,
    turn,
  });
  const { view, senderOf, jids, outgoing, holder, tray, items, last } = reading;
  const { messages, loaded } = view;
  const connected = account.status === 'connected';
  const online = connected && !!account.online;
  const chat: ChatAddress = { account: id, jids, movedOn: people.movedOn };
  const onReply = useCallback(
    (message: Message) => {
      writing.quote(jid, message);
      box.current?.focus();
    },
    [writing, jid, box],
  );
  const section = useRef<HTMLElement>(null);
  // As it came: a later one is of the chat that takes its place.
  const [came] = useState(way);
  /** With the keyboard in one of its parts, also when it was open already. */
  const openPanel = (kind: PanelKind, part: string) => {
    flushSync(() => onPanel(kind));
    section
      .current!.parentElement!.querySelector<HTMLElement>(`.panel ${part}`)
      ?.focus();
  };
  const acts = useActing({
    chat,
    online,
    doing,
    favoring,
    history,
    view,
    people,
    section,
    onReply,
    giveUpOf: ({ key }) =>
      outgoing.some((item) => item.key === key && item.state === 'waiting')
        ? () => writing.giveUp(key)
        : null,
  });
  const { acting, chosen, picks, edited } = acts;
  /** Whose card is open, and where. */
  const [author, setAuthor] = useState<{
    jid: string;
    at: MenuPlace;
    called?: string | null;
    text?: string;
  } | null>(null);
  const onAuthor = useCallback(
    (jid: string, at: MenuPlace, called: string | null = null, text = '') =>
      setAuthor({ jid, at, called, text }),
    [],
  );
  const sharing = useMemo(
    () => ({ account, onChat, onPerson: onAuthor }),
    [account, onChat, onAuthor],
  );
  const closeAuthor = useCallback(() => setAuthor(null), []);
  /** Where the calendar is open. */
  const [dates, setDates] = useState<OpenDates | null>(null);
  // Not with `lazy`: React holds back for 300 ms what comes in place of a fallback, and without the
  // file it takes the whole app away.
  const openDates = useCallback(
    (dates: Dates) =>
      void loadCalendar().then(({ default: Calendar }) =>
        setDates({ ...dates, Calendar }),
      ),
    [],
  );
  const closeDates = useCallback(() => setDates(null), []);
  /** Who is being saved in the contacts. */
  const [saving, setSaving] = useState<Savable | null>(null);
  const closeSaving = useCallback(() => setSaving(null), []);
  const { changing, pinned } = acting;
  // Also when it is chosen again, from a message under one address alone.
  useEffect(() => {
    if (loaded) list.settle(jids);
  }, [list, loaded, jids, turn]);
  const group = jid.endsWith('@g.us');
  const reacting = useSyncExternalStore(doing.subscribe, doing.reacting);
  const reactingIn = ({ key, reaction }: Message): string | null => {
    const emoji = reacting.get(key);
    // The runtime already shows it.
    if (emoji === undefined || sameEmoji(emoji, reaction)) return null;
    return emoji ?? reaction;
  };
  const hearts = useSyncExternalStore(favoring.subscribe, favoring.snapshot);
  useEffect(
    () =>
      favoring.watch((sha256, value) => {
        history.favored(sha256, value);
        return history.refresh();
      }),
    [favoring, history],
  );
  useEffect(() => {
    const unknown = messages.some(
      ({ media }) => media?.sticker?.favorite === null,
    );
    if (online && unknown) favoring.learn();
  }, [favoring, messages, online]);
  const onCopy = useCallback(
    (text: string) => void copyText(text, doing),
    [doing],
  );
  const scroller = useRef<Scroller>(null);
  /** A draft keeps the message it answers, which can have been deleted meanwhile. */
  const latest = (message: Message) =>
    [...messages, ...view.recent].find(({ key }) => key === message.key) ??
    message;
  const sendText = () =>
    writing.send(jid, (message) => quotable(latest(message), chat));
  const joinedNow = jids.length > 1;
  const onFiles: OnFiles = (files, as, folders) => {
    void shipping.add(holder, joinedNow, files, as, folders);
    // The next Enter would send them, so it is not taken from where the person writes, such as
    // a search.
    const active = document.activeElement;
    if (
      !active ||
      active === document.body ||
      section.current!.contains(active)
    )
      giveBack(section.current!);
  };
  const recording = recordings.of(id, jids);
  const speaking = useSyncExternalStore(
    recordings.subscribe,
    () => recording.snapshot().state !== 'empty',
  );
  const onRecord = () => {
    // It would hear what plays here; and what plays next stops it.
    player.give({ pause: () => void recording.pause() });
    void recording.start(joinedNow);
  };
  const { dropping, ...drop } = useGiven(
    // The text box and its files are out of the way while messages are chosen or a voice message is here.
    loaded && !chosen && !speaking && writable(jid) ? onFiles : null,
    shown,
  );
  const answered = () => {
    const message = writing.draft(jid)?.quote ?? null;
    return message && { message, selector: quotable(latest(message), chat) };
  };
  const onSendVoice = () => {
    if (!loaded) return;
    // All of it as it was at the click: the end of the sound takes a moment to come.
    const quote = answered();
    const problem = whyNotNow(
      recording.snapshot().joined && !joinedNow,
      online,
      quote,
      'O áudio continua aqui.',
    );
    if (problem) return recording.refuse(problem, joinedNow);
    void recording.leave((voice) => {
      shipping.speak(jid, joinedNow, voice, quote);
      if (quote && writing.draft(jid)?.quote?.key === quote.message.key)
        writing.quote(jid, null);
      scroller.current?.toEnd();
    });
  };
  /** It goes alone, as an answer if there is one: what is written and the files stay. */
  const onSticker: OnSticker = (sticker) => {
    const quote = answered();
    const stays = 'A figurinha não foi enviada.';
    // It is old news once another one is chosen.
    if (writing.notice(jid)?.endsWith(stays)) writing.dismiss(jid);
    const problem = whyNotNow(false, online, quote, stays);
    if (problem) {
      writing.warn(jid, problem);
      return null;
    }
    const key = shipping.stick(jid, joinedNow, sticker, quote);
    if (quote) writing.quote(jid, null);
    scroller.current?.toEnd();
    return key;
  };
  const ship = ({ items }: Tray): boolean => {
    const words = trimmed(writing.draft(jid) ?? silent);
    const quote = answered();
    if (!words.text || items.some(takesText)) {
      if (!shipping.send(holder, joinedNow, online, quote, words)) return false;
      writing.empty(jid);
      return true;
    }
    // No audio takes a text: it goes first, as a message, with the answer. Both can leave, or
    // neither does.
    return (
      shipping.ready(holder, joinedNow, online, quote, words) &&
      sendText() &&
      shipping.send(holder, joinedNow, online, null)
    );
  };
  const onSend = () => {
    // Until it is read, nobody knows whether the draft is still for this address.
    if (!loaded) return;
    const waits = tray && (tray.items.length > 0 || tray.preparing > 0);
    if (waits ? ship(tray) : sendText()) scroller.current?.toEnd();
  };

  const uncertain = new Set(
    outgoing.flatMap(({ key, state }) => (state === 'uncertain' ? [key] : [])),
  );
  const authorOf = ({ fromMe, participant, jid }: Message) =>
    fromMe
      ? { name: 'Você', tone: null }
      : {
          name: people.name(participant ?? jid),
          tone: hue(participant ?? jid),
        };
  const loadedById = useMemo(() => originals(messages), [messages]);
  const row = (item: Item) => {
    const { message, call } = item;
    /** Who wrote it, on the first of the messages of each person in a group. */
    const author =
      group && message && !message.fromMe && !item.joined
        ? message.participant
        : null;
    const quoted = message?.quote?.participant ?? null;
    const own = quoted !== null && people.isSelf(quoted);
    return (
      <Row
        key={item.key}
        id={item.key}
        message={message}
        call={call}
        caller={
          group && call?.caller && !call.outgoing
            ? people.name(call.caller)
            : null
        }
        notice={noticeText(item.pin, group ? null : title, people.mentioned)}
        day={item.day}
        joined={item.joined}
        sender={message ? senderOf(message) : 'other'}
        author={author && people.name(author)}
        onAuthor={onAuthor}
        account={id}
        named={author && people.known(author)}
        quoted={
          !message?.quote
            ? null
            : own
              ? 'Você'
              : quoted
                ? people.name(quoted)
                : 'Mensagem'
        }
        quotedTone={quoted && !own ? hue(quoted) : null}
        original={
          (message?.quote?.id && loadedById.get(message.quote.id)) || null
        }
        pinned={message !== null && pinned.has(pinKey(message))}
        target={item.key === view.target?.key && !view.target.land}
        onLanded={history.landed}
        onQuote={history.goQuoted}
        readReceipts={account.readReceipts}
        unconfirmed={uncertain.has(item.key)}
        reacting={message ? reactingIn(message) : null}
        changing={(message && changing.get(message.key)) ?? null}
        heart={message && lookIn(hearts, message)}
        onHeart={acts.onHeart}
        onMenu={acts.openMenu}
        onInfo={acts.openAbout}
        unreactOf={acts.unreactOf}
        chosen={chosen && chosen.has(item.key)}
        onChoose={acts.onChoose}
      />
    );
  };
  const onRows = useCallback(
    (shown: readonly Item[]) => people.want(peopleOf(jid, shown)),
    [people, jid],
  );
  useLayoutEffect(() => people.want([jid]), [people, jid]);

  const title =
    view.loaded && people.answered(jid)
      ? people.name(jid, view.chat?.name)
      : listed;
  const savable = savableOf(people, someoneOf(people, jid));
  const closePanel = useCallback(() => {
    // The conversation is on screen again before its box gets the keyboard.
    flushSync(() => onPanel(null));
    giveBack(section.current!);
  }, [onPanel]);
  const covered = () =>
    getComputedStyle(section.current!).visibility === 'hidden';
  const checkSeen = useSeen({
    account,
    history,
    list,
    marking,
    left,
    inSight: () => shown && !covered(),
  });
  const onPlace = (place: Place | null) => {
    const wasAway = history.place !== null;
    history.keep(place);
    if (wasAway && !place) checkSeen();
  };
  // Nobody writes in a box they cannot see: the panel or the list can be over it. WebKit alone
  // still gives it the keys.
  useLayoutEffect(() => {
    const look = () => {
      if (!covered()) return;
      takeAway(section.current!);
      void recording.pause();
    };
    // The settings leave it in sight of nobody, but in its place.
    if (!shown) void recording.pause();
    look();
    window.addEventListener('resize', look);
    return () => window.removeEventListener('resize', look);
  }, [panel, shown, recording]);
  return (
    <div className="split">
      <section
        ref={section}
        className={['conversation', panel && 'with-panel', group && 'in-group']
          .filter(Boolean)
          .join(' ')}
        {...drop}
        data-way={came}
        aria-label={title}
        onMouseDownCapture={acts.onPress}
        onDoubleClick={acts.onDoubleClick}
        onClick={(event) =>
          clickedAround(box, event.target, () => scroller.current?.toEnd())
        }
      >
        <Header
          jid={jid}
          title={title}
          whose={whose}
          people={people}
          view={view}
          onDetails={() => onPanel('details')}
          onSave={savable?.name === null ? () => setSaving(savable) : null}
          onSearch={() => {
            const button = section
              .current!.querySelector('.find')!
              .getBoundingClientRect();
            openPanel('search', 'input');
            if (panel === 'search') return;
            growSearch(
              section.current!.parentElement!.querySelector('.panel')!,
              button,
            );
          }}
        />
        {under}
        <Strips account={account} view={view} history={history} />
        {view.pinned.length > 0 && (
          <PinnedBar
            messages={view.pinned}
            name={people.mentioned}
            onOpen={history.go}
            onMenu={acts.openPinnedMenu}
          />
        )}
        {view.loaded ? (
          <MediaScene
            account={id}
            history={history}
            connected={connected}
            shown={shown}
            onCopy={onCopy}
            onKey={onKey}
          >
            <ShippingContext value={shipping}>
              <SharingContext value={sharing}>
                <Scroller
                  ref={scroller}
                  items={items}
                  target={view.target}
                  hasOlder={view.hasOlder}
                  hasNewer={view.hasNewer}
                  newest={last.at(-1)?.key ?? null}
                  top={
                    <p className="top">
                      {view.hasOlder
                        ? connected &&
                          !view.problem &&
                          'Carregando mensagens mais antigas…'
                        : items.length
                          ? 'Não há mensagens mais antigas guardadas.'
                          : view.chat &&
                            'Nenhuma mensagem guardada nesta conversa.'}
                    </p>
                  }
                  row={row}
                  onMore={history.ask}
                  onEnd={history.present}
                  onDates={view.dated && items.length ? openDates : null}
                  place={history.place}
                  onPlace={onPlace}
                  onRows={onRows}
                />
                {!view.chat && !items.length && (
                  <p className="top new">Diga oi</p>
                )}
                {edited && (
                  <Editing
                    message={edited}
                    account={account}
                    bubble={row({
                      key: edited.key,
                      day: null,
                      joined: true,
                      message: edited,
                    })}
                    chat={chat}
                    online={online}
                    doing={doing}
                    name={people.mentioned}
                    reread={history.refresh}
                    onClose={acts.endEditing}
                  />
                )}
              </SharingContext>
            </ShippingContext>
          </MediaScene>
        ) : (
          // Otherwise a strip above says why there are none.
          connected && !view.problem && <Waiting />
        )}
        {picks ? (
          <ChoiceBar acts={acts} picks={picks} />
        ) : (
          <Composer
            account={account}
            whose={whose}
            writing={writing}
            jid={jid}
            box={box}
            authorOf={authorOf}
            latest={latest}
            onSend={onSend}
            onFiles={loaded ? onFiles : null}
            recording={recording}
            onRecord={loaded ? onRecord : null}
            onSendVoice={onSendVoice}
            onSticker={loaded ? onSticker : null}
            favoring={favoring}
            tray={tray}
            shipping={shipping}
            holder={holder}
          />
        )}
        {dates && (
          <dates.Calendar
            {...dates}
            history={history}
            onClose={closeDates}
            onEnd={() => scroller.current!.toEnd()}
          />
        )}
        {dropping && <p className="dropping">Solte aqui para anexar</p>}
        {author && (
          <ContactCard
            {...author}
            account={account}
            people={people}
            doing={doing}
            onChat={(jid) => {
              if (author.text) writing.offer(jid, author.text);
              closeAuthor();
              onChat(jid);
            }}
            onMore={() => {
              closeAuthor();
              openPanel({ person: author.jid }, 'header button');
            }}
            onSave={(person) => {
              // First, so that the window gives the keyboard back to the name.
              flushSync(closeAuthor);
              setSaving(person);
            }}
            onClose={closeAuthor}
          />
        )}
        <Windows
          acts={acts}
          account={account}
          whose={whose}
          forwarding={forwarding}
          pinned={view.pinned}
          latest={latest}
          people={people}
          history={history}
        />
      </section>
      {panel && (
        <Panel
          kind={panel}
          part={part}
          whose={whose}
          account={account}
          people={people}
          doing={doing}
          jid={jid}
          title={title}
          history={history}
          shown={shown}
          onKind={onPanel}
          onChat={onChat}
          onSave={setSaving}
          onClose={closePanel}
          onOpen={(messageId) => {
            // Over the conversation, it would hide the message.
            if (covered()) closePanel();
            history.go(messageId);
          }}
        />
      )}
      {saving && (
        <SavingContact
          person={saving}
          part={part}
          onSaved={(confirmed) => people.renamed(confirmed, saving.addresses)}
          onClose={closeSaving}
        />
      )}
    </div>
  );
}

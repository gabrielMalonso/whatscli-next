import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { MouseEvent, RefObject } from 'react';
import { flushSync } from 'react-dom';
import type { Doing } from '../actions/doing.ts';
import type { MenuPlace } from '../actions/Floating.tsx';
import type { MenuItem } from '../actions/Menu.tsx';
import type { Source } from '../forward/forwarding.ts';
import { downloads } from '../media/downloading.ts';
import { togetherWith } from '../media/together.ts';
import { saidWithNames } from '../list/text.ts';
import { chooseIn } from '../select/choosing.ts';
import type { Chosen } from '../select/choosing.ts';
import type { ChatAddress, Selector } from './address.ts';
import type { History, HistoryView } from './history.ts';
import { hearting, menuOf, pinnedMenu, unreact } from './menu.ts';
import type { Acting } from './menu.ts';
import { kindOf, pinKey } from './message.ts';
import type { Message } from './message.ts';
import type { Favoring } from '../stickers/favoring.ts';
import type { People } from './people.ts';
import { giveBack } from './typing.ts';
import { quotable } from './writing.ts';

type Selected = { key: string | undefined; text: string };

/** The text selected inside one message, which is then what is copied. */
function readSelected(): Selected | null {
  const selection = getSelection();
  const node = selection?.anchorNode;
  const row = (node instanceof Element ? node : node?.parentElement)?.closest(
    '[data-key]',
  );
  return row instanceof HTMLElement && row.contains(selection!.focusNode)
    ? { key: row.dataset.key, text: selection!.toString() }
    : null;
}

/** The key of the message whose line the pointer is on, beside its bubble and never over it. */
function besideOf({ target, clientY }: MouseEvent): string | null {
  const area =
    target instanceof Element &&
    target.matches('.area, .entries, .entry') &&
    target.closest('.area');
  if (!area) return null;
  // The line goes on past the row, which is not as wide as the window can be.
  const { left, width } = area
    .querySelector('.entries')!
    .getBoundingClientRect();
  const row = document
    .elementFromPoint(left + width / 2, clientY)
    ?.closest<HTMLElement>('.entry');
  // The day over a message is not of its line.
  const day = row?.querySelector('.day')?.getBoundingClientRect();
  return (!(day && clientY < day.bottom) && row?.dataset.key) || null;
}

/** For the card of an own message: over its bubble, from the ticks, which close it too. */
function overBubble(section: HTMLElement, key: string): MenuPlace | null {
  const row = section.querySelector(`[data-key="${CSS.escape(key)}"]`);
  const bubble = row?.querySelector('.bubble')?.getBoundingClientRect();
  const ticks = row?.querySelector<HTMLElement>('.ticks') ?? undefined;
  const from = (ticks ?? row?.querySelector('.meta'))?.getBoundingClientRect();
  if (!bubble || !from) return null;
  const { innerHeight } = window;
  // A long message leaves room only over itself.
  const room = Math.max(bubble.top, innerHeight - bubble.bottom);
  const { top, bottom } = room > innerHeight * 0.3 ? bubble : from;
  return {
    x: from.left + from.width / 2,
    y: from.top + from.height / 2,
    beside: {
      right: bubble.right,
      // It can go on past the window.
      top: Math.min(top, innerHeight),
      bottom: Math.max(bottom, 0),
    },
    opener: ticks,
  };
}

export type Acts = ReturnType<typeof useActing>;

/**
 * What the person is doing to the messages of an open chat: the menu, those being chosen, and
 * the window that is open. `Windows.tsx` draws it, except the window that edits, which needs the
 * rows of `Conversation.tsx`.
 */
export function useActing({
  chat,
  online,
  doing,
  favoring,
  history,
  view: { messages, loaded, pinned: pinnedMessages },
  people,
  section,
  onReply,
  giveUpOf,
}: {
  chat: ChatAddress;
  online: boolean;
  doing: Doing;
  favoring: Favoring;
  history: History;
  view: HistoryView;
  people: People;
  /** The conversation, whose text box gets the keyboard back. */
  section: RefObject<HTMLElement | null>;
  onReply: (message: Message) => void;
  /** Gives up a message that waits here to be sent, or null for any other. */
  giveUpOf: (message: Message) => (() => void) | null;
}) {
  const { jids } = chat;
  const [menu, setMenu] = useState<{
    items: readonly MenuItem[];
    at: MenuPlace;
  } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), [setMenu]);
  const [reacting, setReacting] = useState<{
    message: Message;
    target: Selector;
    at: MenuPlace;
  } | null>(null);
  const endReacting = useCallback(() => setReacting(null), []);
  /** The own message whose card is open. */
  const [about, setAbout] = useState<{
    message: Message;
    at: MenuPlace;
  } | null>(null);
  const closeAbout = useCallback(() => setAbout(null), []);
  const openAbout = useCallback(
    (message: Message) => {
      const at = overBubble(section.current!, message.key);
      if (at) setAbout({ message, at });
    },
    [section],
  );
  /** The keys of the messages being chosen, or null while none are. */
  const [chosen, setChosen] = useState<ReadonlySet<string> | null>(null);
  /** The last one that was clicked, for a click with Shift. */
  const clicked = useRef<string | null>(null);
  const loadedNow = useRef(messages);
  useLayoutEffect(() => {
    loadedNow.current = messages;
  });
  const onChoose = useCallback((one: Chosen) => {
    const before = clicked.current;
    clicked.current = one.key;
    setChosen((chosen) =>
      chooseIn(chosen ?? new Set(), loadedNow.current, one, before),
    );
  }, []);
  const onWalk = useCallback((keys: readonly string[]) => {
    clicked.current = keys.at(-1) ?? null;
    setChosen((chosen) => new Set([...(chosen ?? []), ...keys]));
  }, []);
  const beginChoice = ({ key }: Message) => {
    clicked.current = key;
    setChosen(new Set([key]));
  };
  // As they are now, oldest first: one can be deleted while others are being chosen.
  const picks =
    chosen &&
    messages
      // One deleted for the account is not drawn, so nobody could take it out.
      .filter((one) => chosen.has(one.key) && kindOf(one) !== 'hidden')
      .reverse();
  const [forwarded, setForwarded] = useState<readonly Source[] | null>(null);
  const endChoice = useCallback(() => {
    // The text box is back before it gets the keyboard.
    flushSync(() => setChosen(null));
    giveBack(section.current!);
  }, [section]);
  const [unwanted, setUnwanted] = useState<readonly Message[] | null>(null);
  const [pinning, setPinning] = useState<Message | null>(null);
  const [editing, setEdited] = useState<Message | null>(null);
  const edited =
    editing && (messages.find(({ key }) => key === editing.key) ?? editing);
  const changing = useSyncExternalStore(doing.subscribe, doing.changing);
  // As the button went down: on macOS, the right button then selects the word under it.
  const selected = useRef<Selected | null>(null);
  /** Beside which message the first of two clicks was: the messages can move between them. */
  const pressed = useRef<string | null>(null);
  const pinned = useMemo(
    () => new Set(pinnedMessages.map(pinKey)),
    [pinnedMessages],
  );
  useEffect(() => {
    if (loaded) doing.pinsSeen(jids, pinned);
    // Also as a change ends: a pin can show before nobody confirms it.
  }, [doing, loaded, jids, pinned, changing]);
  const acting: Acting = {
    chat,
    online,
    doing,
    favoring,
    changing,
    pinned,
    reread: history.refresh,
  };
  /** What two clicks beside a message answer, if its menu would. */
  const answered = (event: MouseEvent): Message | null => {
    const key = chosen ? null : besideOf(event);
    const message = messages.find((one) => one.key === key);
    return message && key === pressed.current && quotable(message, chat)
      ? message
      : null;
  };
  const itemsFor = (message: Message): MenuItem[] => {
    const picked = selected.current;
    const together = togetherWith(message, messages);
    return menuOf(message, acting, {
      copied:
        (picked?.key === message.key && picked.text) ||
        (message.text &&
          saidWithNames(message.text, message.mentions, people.mentioned)),
      onInfo: () => openAbout(message),
      onReact: (target, at) => setReacting({ message, target, at }),
      onReply: () => onReply(message),
      onForward: () => beginChoice(message),
      onSelect: () => beginChoice(message),
      onDownload: (how) => void downloads.start(chat.account, message, how),
      together: together.length,
      onDownloadAll: (how) =>
        void downloads.startAll(chat.account, together, how),
      onPin: () => setPinning(message),
      onEdit: () => setEdited(message),
      onDelete: () => setUnwanted([message]),
      onGiveUp: giveUpOf(message),
    });
  };
  // The rows are drawn again only for what they show, so they get one function for ever.
  const latestItems = useRef(itemsFor);
  const latestActing = useRef(acting);
  useLayoutEffect(() => {
    latestItems.current = itemsFor;
    latestActing.current = acting;
  });
  const unreactOf = useCallback(
    (message: Message) => unreact(message, latestActing.current),
    [],
  );
  const onHeart = useCallback(
    (message: Message) => hearting(message, latestActing.current)?.run(),
    [],
  );
  const openMenu = useCallback(
    (message: Message, at: MenuPlace) => {
      const items = latestItems.current(message);
      if (items.length) setMenu({ items, at });
    },
    [setMenu],
  );
  return {
    acting,
    menu,
    openMenu,
    about,
    openAbout,
    closeAbout,
    unreactOf,
    onHeart,
    openPinnedMenu: (message: Message, at: MenuPlace) =>
      setMenu({ items: pinnedMenu(message, acting, history.go), at }),
    closeMenu,
    reacting,
    endReacting,
    /** Before anything else a press does. */
    onPress: (event: MouseEvent) => {
      selected.current = readSelected();
      if (event.detail < 2) pressed.current = besideOf(event);
      // Or the web view would select the word that is nearest.
      else if (answered(event)) event.preventDefault();
    },
    onDoubleClick: (event: MouseEvent) => {
      const message = answered(event);
      if (message) onReply(message);
    },
    chosen,
    picks,
    onChoose,
    onWalk,
    endChoice,
    forwarded,
    setForwarded,
    unwanted,
    setUnwanted,
    pinning,
    setPinning,
    edited,
    endEditing: () => {
      setEdited(null);
      giveBack(section.current!);
    },
    /** A window that had the keyboard is gone. */
    back: () => giveBack(section.current!),
  };
}

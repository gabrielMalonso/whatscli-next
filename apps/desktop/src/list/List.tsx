import {
  Component,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { describe, partOf, Whose } from '../account.tsx';
import type { Part } from '../account.tsx';
import { Menu } from '../actions/Menu.tsx';
import type { MenuItem } from '../actions/Menu.tsx';
import { below, opens } from '../actions/Floating.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import type { Color } from '../bridge.ts';
import { command, composing } from '../conversation/typing.ts';
import { Muting } from '../muting/Muting.tsx';
import { Peeked } from '../peeking/Peeked.tsx';
import { usePeek } from '../peeking/peeking.ts';
import { recordings } from '../recording/all.ts';
import { AwayChats } from '../snoozing/AwayChats.tsx';
import './numbers.css';
import './starred.css';
import { awayName, blocksOf } from './blocks.ts';
import { chatItems, snoozeItems } from './chatItems.ts';
import { Icon } from './icons.tsx';
import type { IconName } from './icons.tsx';
import type { AllChats } from './all.ts';
import type { Item } from './items.ts';
import type { Filter, ListModel } from './model.ts';
import { Moves } from './moves.ts';
import { Nothing } from './Nothing.tsx';
import { chatAt, firstChats, useNumbers } from './numbers.ts';
import { Chat, FoundMessage } from './Row.tsx';
import { RowActions } from './RowActions.tsx';
import { Widths } from './widths.ts';
import { isOpen } from './opened.ts';
import type { ChatRow } from './rows.ts';
import { formatPhone } from './text.ts';
import { Tint } from '../tint.tsx';
import { unreadIn, unreadText } from '../unread.ts';
import type { Unread } from '../unread.ts';
import { between, layOut, shift } from './window.ts';
import type { Layout } from './window.ts';

/** In the order of the menu and of the keys. */
const filters: [Filter, string, IconName][] = [
  ['all', 'Tudo', 'chat'],
  ['unread', 'Não lidas', 'unread'],
  ['agent', 'Do agente', 'agent'],
  ['archived', 'Arquivadas', 'archive'],
];
const filterName = 'Filtro';
const starredName = 'Favoritas';
/** What a filter says beside its name. */
const countIn = (filter: Filter, unread: Unread): string | undefined =>
  filter === 'unread' && unread.count ? unreadText(unread) : undefined;

/** Scrolling draws again once per this many pixels, with as much more on each side. */
const step = 120;
const floor = (value: number) => Math.floor(value / step) * step;

type Heights = Record<Item['type'] | 'tall', number>;
type Theme = { heights: Heights; widths: Widths };

/** Sizes come from the theme, which is the only place with them. */
function readTheme(whose: boolean): Theme {
  const style = getComputedStyle(document.documentElement);
  const size = (name: string) =>
    parseFloat(style.getPropertyValue(`--${name}`)) || 0;
  const height = (name: string) => size(`row-${name}`) || 60;
  const more = whose ? height('whose') : 0;
  const context = document.createElement('canvas').getContext('2d')!;
  const font = (weight: string) =>
    `${style.getPropertyValue(weight)} ${size('font-size')}px ${style.getPropertyValue('--font')}`;
  const [normal, bold] = [font('--font-weight'), font('--font-weight-strong')];
  return {
    heights: {
      chat: height('chat') + more,
      // The line of the account makes three already.
      tall: height(whose ? 'chat' : 'chat-tall') + more,
      found: height('found') + more,
      heading: height('heading'),
      away: height('heading'),
      note: height('note'),
    },
    widths: new Widths(
      (text, strong) => {
        context.font = strong ? bold : normal;
        return context.measureText(text).width;
      },
      { icon: size('icon'), space: size('space'), count: size('count') },
    ),
  };
}

/** `fresh` when it was not read yet. */
const classOf = (
  item: Item,
  active: boolean,
  tall: boolean,
  looked: boolean,
): string =>
  [
    'row',
    active && 'active',
    looked && 'looked',
    item.type === 'chat' && tall && 'tall',
    item.type === 'chat' && item.chat.unread === true && 'fresh',
    item.type === 'found' && 'starred',
  ]
    .filter(Boolean)
    .join(' ');

/**
 * Read again when the person chooses other rows, which is a class of the root element, and when
 * the emoji are there, which are as wide as their font says.
 */
function useTheme(whose: boolean): Theme {
  const [theme, setTheme] = useState(() => readTheme(whose));
  const [early] = useState(() => document.fonts.status === 'loading');
  useLayoutEffect(() => {
    let here = true;
    const again = () => {
      if (here) setTheme(readTheme(whose));
    };
    const observer = new MutationObserver(again);
    observer.observe(document.documentElement, { attributeFilter: ['class'] });
    if (early) void document.fonts.ready.then(again);
    return () => {
      here = false;
      observer.disconnect();
    };
  }, [whose, early]);
  return theme;
}

type Drawn = {
  moves: Moves;
  layout: Layout;
  place: number;
  aside: boolean;
};

/** Before a change of the list is in the document, which only a class component is told. */
class BeforeChange extends Component<Drawn> {
  override getSnapshotBeforeUpdate({ layout, place, aside }: Drawn): null {
    const { props } = this;
    // What changes as the list takes the place of a chat, or gives it back, is there at once: a row
    // that slides then could go from under a finger.
    if (
      layout !== props.layout &&
      place === props.place &&
      aside === props.aside
    )
      props.moves.look(layout, props.layout);
    return null;
  }
  /** React asks for it with the one above. */
  override componentDidUpdate(): void {}
  override render(): null {
    return null;
  }
}

export function List({
  parts,
  tabbed,
  model,
  box,
  onOpen,
  onSearch,
}: {
  /** One account, or all of them for the list of all, whose rows then say which is theirs. */
  parts: readonly Part[];
  /** The accounts are over the list, and say which one is on screen. */
  tabbed: boolean;
  model: ListModel | AllChats;
  /** The rows, for whoever gives them the keyboard back. */
  box: RefObject<HTMLDivElement | null>;
  onOpen: () => void;
  /** Opens the search window. */
  onSearch: () => void;
}) {
  useSyncExternalStore(model.subscribe, model.snapshot);
  const several = parts.length > 1;
  const { heights, widths } = useTheme(several);
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  /** The width of what a chat says, with its marks. */
  const [room, setRoom] = useState(Infinity);
  const [top, setTop] = useState(0);
  const { items, place } = model;
  // What is away stands after the list, which has no end while there is more to read.
  const away = items.findIndex(({ type }) => type === 'away');
  const listed = away < 0 ? items.length : away;
  const heightOf = useCallback(
    (item: Item): number =>
      item.type === 'note' && item.icon
        ? // It stands below, in what is left of the list.
          0
        : item.type === 'chat' &&
            // As low as the others, they have one line.
            heights.tall > heights.chat &&
            widths.two(item, room)
          ? heights.tall
          : heights[item.type],
    [heights, widths, room],
  );
  const [layout, awayLayout] = useMemo(() => {
    const sized = items.map((item) => ({
      key: item.key,
      height: heightOf(item),
    }));
    return [layOut(sized.slice(0, listed)), layOut(sized.slice(listed + 1))];
  }, [items, listed, heightOf]);
  const blocks = useMemo(() => blocksOf(items), [items]);
  const bare = items.find((item) => item.type === 'note' && item.icon);
  const count = blocks.reduce((sum, { from, end }) => sum + end - from, 0);

  useEffect(() => model.show(), [model]);
  useEffect(() => {
    window.addEventListener('focus', model.refreshDay);
    return () => window.removeEventListener('focus', model.refreshDay);
  }, [model]);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setSize(entry!.contentRect),
    );
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, [box]);

  const [first, end] = between(layout, top - step, top + height + 2 * step);
  const isChat = ({ type }: Item) => type === 'chat';
  const someChat = items.some(isChat);
  // What is away is always drawn.
  const chatDrawn =
    items.slice(first, end).some(isChat) || items.slice(listed).some(isChat);
  // Before the list goes to its place, which depends on the heights.
  useLayoutEffect(() => {
    const words = box.current!.querySelector('.said');
    if (words) setRoom(words.clientWidth);
  }, [box, width, heights, chatDrawn]);
  const [moves] = useState(() => new Moves(box));
  const shows = `${model.filter} ${model.starred}`;
  const drawn = useRef<{
    layout: Layout;
    place: number;
    shows: string;
  } | null>(null);
  useLayoutEffect(() => {
    if (someChat && room === Infinity) return;
    const element = box.current!;
    const before = drawn.current;
    drawn.current = { layout, place, shows };
    const by =
      before?.place === place
        ? shift(before.layout, layout, model.scroll, element.clientHeight)
        : 0;
    const wanted = model.scroll + by;
    if (element.scrollTop !== wanted) element.scrollTo(0, wanted);
    model.scrolled(element.scrollTop);
    setTop(floor(element.scrollTop));
    if (before && before.shows !== shows) moves.turn();
    else moves.play();
  }, [model, box, layout, place, shows, someChat, room, moves]);
  useEffect(() => {
    if (height) model.look(...between(layout, top, top + step + height));
  }, [model, layout, top, height]);

  const reveal = useCallback(
    (index: number) => {
      const element = box.current!;
      if (index >= listed)
        return document
          .getElementById(`item-${index}`)
          ?.scrollIntoView({ block: 'nearest' });
      const dock = element.querySelector<HTMLElement>('.away');
      const room = element.clientHeight - (dock?.offsetHeight ?? 0);
      // The first one of a group shows its heading too.
      const from = items[index - 1]?.type === 'heading' ? index - 1 : index;
      const [start, end] = [layout.tops[from], layout.tops[index + 1]];
      if (start === undefined || end === undefined) return;
      if (start < element.scrollTop) element.scrollTo(0, start);
      else if (end > element.scrollTop + room) element.scrollTo(0, end - room);
      // The event comes later, and a row that changes of height before it would undo this.
      model.scrolled(element.scrollTop);
    },
    [model, box, items, layout, listed],
  );
  const { peek, peeked } = usePeek(parts, model, box);
  const pick = (item: Item | undefined) => {
    if (item?.type !== 'chat' && item?.type !== 'found') return;
    model.pick(item.key);
    onOpen();
  };
  const [numbered, setNumbered] = useState<readonly string[] | null>(null);
  // As the list is now, which can be newer than what is drawn.
  const showNumbers = useNumbers((index) =>
    pick(chatAt(model.items, numbered, index)),
  );
  if (showNumbers !== (numbered !== null))
    setNumbered(showNumbers ? firstChats(items).map(({ key }) => key) : null);
  const [menu, setMenu] = useState<{
    label: string;
    items: readonly MenuItem[];
    at: MenuPlace;
    /** Of the account of its chat. */
    color?: Color;
    /** The key of that chat. */
    of?: string;
  } | null>(null);
  /** The button that opened a menu can end in a click, which would open the chat or archive it. */
  const forMenu = useRef(false);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [muting, setMuting] = useState<{ chat: ChatRow; part: Part } | null>(
    null,
  );
  const openTimes = (item: ChatItem, part: Part, at: MenuPlace) =>
    setMenu({
      label: 'Adiar',
      items: snoozeItems(item.chat, part),
      at,
      color: part.color,
      of: item.key,
    });
  /** Opening it changes nothing. It names what the row shows now, not later. */
  const openMenu = (item: Item | undefined, at: MenuPlace) => {
    const part = item?.type === 'chat' && partOf(parts, item);
    if (!part) return;
    const { chat } = item;
    const { color } = part;
    const items = chatItems(chat, part, () => setMuting({ chat, part }), [
      {
        icon: 'clock',
        label: 'Adiar',
        run: () => openTimes(item, part, at),
      },
    ]);
    if (items.length)
      setMenu({ label: 'Conversa', items, at, color, of: item.key });
  };
  /** Out of the starred messages. */
  const leave = () => {
    model.search('');
    box.current?.focus();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (composing(event.nativeEvent)) return;
    if (
      event.target === box.current &&
      (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))
    ) {
      event.preventDefault();
      const row = document.getElementById(`item-${active}`);
      const { left, bottom } = (row ?? box.current).getBoundingClientRect();
      openMenu(items[active], { x: left, y: bottom });
      return;
    }
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const inBox = event.target === box.current;
    const page = Math.max(1, Math.floor(height / heights.tall) - 1);
    const moves: Record<string, number> = {
      ArrowDown: 1,
      ArrowUp: -1,
      ...(inBox && {
        PageDown: page,
        PageUp: -page,
        Home: -Infinity,
        End: Infinity,
      }),
    };
    const steps = moves[event.key];
    const filter = inBox && filters[Number(event.key) - 1];
    if (steps !== undefined) {
      // The buttons of the row go when the arrows leave it.
      if (event.target instanceof Element && event.target.closest('.row'))
        box.current!.focus();
      const to = model.move(steps);
      reveal(to);
      peek.follow(model.items[to]?.key ?? '');
    } else if (event.key === ' ' && inBox && items[model.active]) {
      if (!event.repeat) peek.toggle(items[model.active]!.key);
    } else if (
      event.key === 'Enter' &&
      // Held since a menu, it is still for the menu.
      !event.repeat &&
      inBox
    )
      pick(
        items[model.active] ??
          items.find(({ type }) => type === 'chat' || type === 'found'),
      );
    else if (event.key === 'Escape') {
      leave();
    } else if (filter) model.choose(filter[0]);
    else return;
    event.preventDefault();
  };

  /** As `keyboard.ts` says: whether the person goes through the window with the keyboard. */
  const [byKeys, setByKeys] = useState(false);
  const noteKeys = () =>
    setByKeys('keyboard' in document.documentElement.dataset);

  const { active, opened } = model;
  const unread = unreadIn(parts.map(({ account }) => account));
  const problems = parts.flatMap(({ account, called, model: { problem } }) =>
    !problem
      ? []
      : !several
        ? [problem]
        : // Otherwise it is among the missing ones.
          account.status === 'connected'
          ? [`${called}: ${problem}`]
          : [],
  );
  const activeId =
    (active >= first && active < end) || active > listed
      ? `item-${active}`
      : undefined;
  const isOpened = (item: Item) =>
    item.type === 'chat'
      ? item.account === opened?.account && isOpen(item.chat, opened)
      : item.type === 'found' &&
        item.account === opened?.account &&
        !!opened?.jids.includes(item.found.jid) &&
        item.found.brief.id === opened.messageId;
  /** `others` corrects its place for the headings above it, and `top` is its place in its block. */
  const row = (item: Item, index: number, others: number, top: number) => {
    if (item.type !== 'chat' && item.type !== 'found') return null;
    const part = partOf(parts, item);
    if (!part) return null;
    return (
      <div
        key={item.key}
        data-key={item.key}
        id={`item-${index}`}
        className={classOf(
          item,
          index === active,
          heightOf(item) > heights.chat,
          item.key === peeked?.item.key,
        )}
        role="option"
        aria-selected={isOpened(item)}
        aria-setsize={count}
        aria-posinset={index + 1 + others}
        style={{ top, height: heightOf(item) }}
        onClick={() => pick(item)}
        onContextMenu={(event) => {
          event.preventDefault();
          forMenu.current = true;
          openMenu(item, { x: event.clientX, y: event.clientY });
        }}
      >
        {item.type === 'chat' ? (
          <Chat
            chat={item.chat}
            part={part}
            actions={
              <RowActions
                chat={item.chat}
                part={part}
                reached={byKeys && index === active}
                box={box}
                onSnooze={(at) => openTimes(item, part, at)}
                onMenu={(at) => openMenu(item, at)}
              />
            }
            reached={byKeys && index === active}
            held={!!menu?.at.opener && menu.of === item.key}
            number={
              numbered?.includes(item.key)
                ? `${command}${numbered.indexOf(item.key) + 1}`
                : null
            }
            opened={item.account === opened?.account ? opened : null}
            waiting={item.waiting === true}
            stays={item.left !== undefined}
            whose={several && <Whose part={part} />}
          />
        ) : (
          <>
            <FoundMessage found={item.found} part={part} />
            {several && <Whose part={part} />}
          </>
        )}
      </div>
    );
  };
  return (
    <section
      className="list"
      aria-label="Conversas"
      onKeyDownCapture={noteKeys}
      onFocus={noteKeys}
      onPointerDown={noteKeys}
      onKeyDown={onKeyDown}
    >
      <Heading
        parts={parts}
        tabbed={tabbed}
        filter={model.filter}
        count={countIn(model.filter, unread)}
        starred={model.starred}
        onBack={leave}
        onFilter={(at) =>
          setMenu({
            label: filterName,
            items: [
              ...filters.map(([filter, label, icon]) => ({
                icon,
                label,
                detail: countIn(filter, unread),
                checked: filter === model.filter,
                run: () => {
                  model.choose(filter);
                  box.current?.focus();
                },
              })),
              // Messages, and not some of the chats: a page of its own.
              {
                icon: 'star',
                label: starredName,
                apart: true,
                run: () => {
                  model.showStarred();
                  box.current?.focus();
                },
              },
            ],
            at,
          })
        }
        onSearch={onSearch}
      />
      <Missing parts={parts} />
      {problems.length > 0 && (
        <p className="notice" role="alert">
          {problems.join(' ')}{' '}
          <button type="button" onClick={() => model.retry()}>
            Tentar de novo
          </button>
        </p>
      )}
      <div
        ref={box}
        id="chats"
        className={bare ? 'rows bare' : 'rows'}
        role="listbox"
        aria-label={model.starred ? starredName : 'Conversas'}
        aria-activedescendant={activeId}
        tabIndex={0}
        onMouseDownCapture={() => {
          forMenu.current = false;
        }}
        onClickCapture={(event) => {
          // One made by a key counts no clicks.
          if (forMenu.current && event.detail) event.stopPropagation();
        }}
        onScroll={(event) => {
          model.scrolled(event.currentTarget.scrollTop);
          setTop(floor(event.currentTarget.scrollTop));
        }}
      >
        <BeforeChange
          moves={moves}
          layout={layout}
          place={place}
          aside={model.aside}
        />
        <div className="all" style={{ height: layout.tops.at(-1) }}>
          {items.slice(first, end).map((item, offset) =>
            item !== bare &&
            (item.type === 'heading' || item.type === 'note') ? (
              <div
                key={item.key}
                data-key={item.key}
                className={
                  item.type === 'heading' && item.waiting
                    ? 'heading waiting'
                    : item.type
                }
                role="presentation"
                style={{
                  top: layout.tops[first + offset],
                  height: heightOf(item),
                }}
              >
                {item.text}
                {item.type === 'heading' && item.waiting && (
                  <span className="number">{unreadText(item.waiting)}</span>
                )}
              </div>
            ) : null,
          )}
          {blocks
            .filter((block) => block.end > first && block.from < end)
            .map(({ key, name, from, end: last, before }) => {
              const top = layout.tops[from]!;
              const start = Math.max(first, from);
              return (
                <div
                  key={key}
                  data-key={key}
                  className="block"
                  role="group"
                  aria-label={name ?? undefined}
                  style={{ top, height: layout.tops[last]! - top }}
                >
                  {items
                    .slice(start, Math.min(end, last))
                    .map((item, offset) =>
                      row(
                        item,
                        start + offset,
                        before - from,
                        layout.tops[start + offset]! - top,
                      ),
                    )}
                </div>
              );
            })}
        </div>
        {bare?.type === 'note' && bare.icon && (
          <Nothing icon={bare.icon} text={bare.text} />
        )}
        {items[away]?.type === 'away' && (
          <AwayChats open={items[away].open}>
            <button
              type="button"
              aria-expanded={items[away].open}
              onClick={() => model.unfold(!model.unfolded)}
            >
              <Icon name="clock" />
              {awayName} <span>{items[away].count}</span>
              <Icon name="forward" />
            </button>
            {items[away].open && (
              <div
                className="block"
                role="group"
                aria-label={awayName}
                style={{ height: awayLayout.tops.at(-1) }}
              >
                {items
                  .slice(away + 1)
                  .map((item, offset) =>
                    row(
                      item,
                      away + 1 + offset,
                      count - items.length,
                      awayLayout.tops[offset]!,
                    ),
                  )}
              </div>
            )}
          </AwayChats>
        )}
      </div>
      {menu && (
        <Tint color={menu.color ?? null}>
          <Menu
            // One menu can open another, which has not run anything yet.
            key={menu.label}
            label={menu.label}
            items={menu.items}
            at={menu.at}
            onClose={closeMenu}
          />
        </Tint>
      )}
      <Peeked peeked={peeked} onOpen={pick} />
      {muting && <Muting {...muting} onClose={() => setMuting(null)} />}
    </section>
  );
}

type ChatItem = Extract<Item, { type: 'chat' }>;

/** Whose list this is, and what it shows of it. */
function Heading({
  parts,
  tabbed,
  filter,
  count,
  starred,
  onBack,
  onFilter,
  onSearch,
}: {
  parts: readonly Part[];
  tabbed: boolean;
  filter: Filter;
  count: string | undefined;
  starred: boolean;
  onBack: () => void;
  onFilter: (at: MenuPlace) => void;
  onSearch: () => void;
}) {
  // The search window would stop it.
  const recording = useSyncExternalStore(recordings.subscribe, () =>
    recordings.live(),
  );
  const [{ account }] = parts as [Part];
  const several = parts.length > 1;
  const name = several ? 'Todas' : account.name;
  const which = several
    ? `${parts.length} contas`
    : formatPhone(`+${account.account}`);
  const title = tabbed ? 'Conversas' : name;
  const [, called] = filters.find(([one]) => one === filter)!;
  return (
    <header>
      {starred && (
        <button
          type="button"
          className="only-icon"
          aria-label="Voltar às conversas"
          onClick={onBack}
        >
          <Icon name="back" />
        </button>
      )}
      <div>
        {starred ? (
          <>
            <h1>{starredName}</h1>
            <p>{name}</p>
          </>
        ) : (
          <>
            <h1
              aria-label={[title, tabbed && name, which]
                .filter(Boolean)
                .join(', ')}
              title={
                !several && account.host ? `${which} · ${account.host}` : which
              }
            >
              {title}
            </h1>
            <button
              type="button"
              className={filter === 'all' ? 'filter' : 'filter on'}
              aria-label={[`${filterName}: ${called}`, count]
                .filter(Boolean)
                .join(', ')}
              {...opens('menu')}
              onClick={(event) => onFilter(below(event.currentTarget))}
            >
              {called}
              {count && <span className="number">{count}</span>}
              <Icon name="menu" />
            </button>
          </>
        )}
      </div>
      <button
        type="button"
        className="only-icon"
        aria-label="Buscar"
        title={`Buscar (${command}K)`}
        disabled={recording}
        // The keyboard stays where it was, to go back there, as with the keys.
        onMouseDown={(event) => event.preventDefault()}
        onClick={onSearch}
      >
        <Icon name="search" />
      </button>
    </header>
  );
}

/** Which accounts can be late or not here at all. The others go on. */
function Missing({ parts }: { parts: readonly Part[] }) {
  const missing = parts.filter(({ account }) => !account.online);
  if (!missing.length) return null;
  const [{ account }] = missing as [Part];
  return (
    <p className="notice" role="status">
      {parts.length > 1
        ? `${missing
            .map(({ account, called }) => `${called}: ${describe(account)[0]}.`)
            .join(
              ' ',
            )} Pode faltar conversa ${missing.length > 1 ? 'dessas contas' : 'dessa conta'}, e os números podem estar incompletos.`
        : `${
            account.status === 'connected'
              ? 'Este runtime está sem conexão com o WhatsApp.'
              : 'Conta desconectada. A conversa aberta mostra o motivo.'
          } As conversas podem estar atrasadas.`}
    </p>
  );
}

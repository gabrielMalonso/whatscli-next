import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { KeyboardEvent, RefObject } from 'react';
import { flushSync } from 'react-dom';
import { describe, partOf, Whose } from '../account.tsx';
import type { Part } from '../account.tsx';
import { copyText } from '../actions/copy.ts';
import type { Mark } from '../actions/doing.ts';
import { Menu } from '../actions/Menu.tsx';
import type { MenuItem } from '../actions/Menu.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { writable } from '../conversation/address.ts';
import { tickOf } from '../conversation/people.ts';
import { composing } from '../conversation/typing.ts';
import { Muting } from '../muting/Muting.tsx';
import { Avatar } from './Avatar.tsx';
import { blocksOf } from './blocks.ts';
import { Found, Spans } from './Found.tsx';
import { Icon } from './icons.tsx';
import type { IconName } from './icons.tsx';
import type { AllChats } from './all.ts';
import type { Filter, Item, ListModel, Opened } from './model.ts';
import type { Found as FoundRow } from './results.ts';
import type { ChatRow } from './rows.ts';
import { formatPhone, listTime, oneLine } from './text.ts';
import { Wait } from './Wait.tsx';
import { recordings } from '../recording/all.ts';
import { unreadIn, unreadText } from '../unread.ts';
import type { Unread } from '../unread.ts';
import { between, layOut, shift } from './window.ts';
import type { Layout } from './window.ts';

const filters: [Filter, string][] = [
  ['all', 'Tudo'],
  ['unread', 'Não lidas'],
  ['agent', 'Do agente'],
  ['archived', 'Arquivadas'],
];

/** Scrolling draws again once per this many pixels, with as much more on each side. */
const step = 120;
const floor = (value: number) => Math.floor(value / step) * step;

/** Heights come from the theme, which is the only place with sizes. */
function rowHeights(whose: boolean): Record<Item['type'], number> {
  const style = getComputedStyle(document.documentElement);
  const height = (name: string) =>
    parseFloat(style.getPropertyValue(`--row-${name}`)) || 60;
  const more = whose ? height('whose') : 0;
  return {
    chat: height('chat') + more,
    found: height('found') + more,
    heading: height('heading'),
    note: height('note'),
  };
}

/** `fresh` when it was not read yet. */
const classOf = (item: Item, active: boolean): string =>
  [
    'row',
    active && 'active',
    item.type === 'chat' && item.chat.unread === true && 'fresh',
  ]
    .filter(Boolean)
    .join(' ');

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || /^(INPUT|TEXTAREA)$/.test(target.tagName));

/** Measured again when the person chooses other rows, which is a class of the root element. */
function useRowHeights(whose: boolean): Record<Item['type'], number> {
  const [heights, setHeights] = useState(() => rowHeights(whose));
  useLayoutEffect(() => {
    const observer = new MutationObserver(() => setHeights(rowHeights(whose)));
    observer.observe(document.documentElement, { attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, [whose]);
  return heights;
}

export function List({
  parts,
  model,
  box,
  onOpen,
  onSearch,
}: {
  /** One account, or all of them for the list of all, whose rows then say which is theirs. */
  parts: readonly Part[];
  model: ListModel | AllChats;
  /** The rows, for whoever gives them the keyboard back. */
  box: RefObject<HTMLDivElement | null>;
  onOpen: () => void;
  /** Called before the search box gets the keyboard, so that it is on screen. */
  onSearch: () => void;
}) {
  useSyncExternalStore(model.subscribe, model.snapshot);
  const search = useRef<HTMLInputElement>(null);
  const several = parts.length > 1;
  const heights = useRowHeights(several);
  const [height, setHeight] = useState(0);
  const [top, setTop] = useState(0);
  const { items, place } = model;
  const layout = useMemo(
    () =>
      layOut(items.map(({ key, type }) => ({ key, height: heights[type] }))),
    [items, heights],
  );
  const blocks = useMemo(() => blocksOf(items), [items]);
  const count = blocks.reduce((sum, { from, end }) => sum + end - from, 0);

  useEffect(() => model.show(), [model]);
  useEffect(() => {
    window.addEventListener('focus', model.refreshDay);
    return () => window.removeEventListener('focus', model.refreshDay);
  }, [model]);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const command = event.ctrlKey || event.metaKey;
      if (
        document.querySelector('dialog[open]') ||
        (command
          ? event.key.toLowerCase() !== 'k' || event.shiftKey || event.altKey
          : event.key !== '/' || isTyping(event.target))
      )
        return;
      event.preventDefault();
      // The box is not there among the starred messages.
      if (model.starred) flushSync(() => model.search(''));
      onSearch();
      search.current?.focus();
      search.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [model, onSearch]);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setHeight(entry!.contentRect.height),
    );
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, [box]);

  const drawn = useRef<{ layout: Layout; place: number } | null>(null);
  useLayoutEffect(() => {
    const element = box.current!;
    const before = drawn.current;
    drawn.current = { layout, place };
    const by =
      before?.place === place
        ? shift(before.layout, layout, model.scroll, element.clientHeight)
        : 0;
    const wanted = model.scroll + by;
    if (element.scrollTop !== wanted) element.scrollTo(0, wanted);
    model.scrolled(element.scrollTop);
    setTop(floor(element.scrollTop));
  }, [model, box, layout, place]);
  useEffect(() => {
    if (height) model.look(...between(layout, top, top + step + height));
  }, [model, layout, top, height]);

  const reveal = useCallback(
    (index: number) => {
      const element = box.current!;
      // The first one of a group shows its heading too.
      const from = items[index - 1]?.type === 'heading' ? index - 1 : index;
      const [start, end] = [layout.tops[from], layout.tops[index + 1]];
      if (start === undefined || end === undefined) return;
      if (start < element.scrollTop) element.scrollTo(0, start);
      else if (end > element.scrollTop + element.clientHeight)
        element.scrollTo(0, end - element.clientHeight);
    },
    [box, items, layout],
  );
  const pick = (item: Item | undefined) => {
    if (item?.type !== 'chat' && item?.type !== 'found') return;
    model.pick(item.key);
    onOpen();
  };
  const [menu, setMenu] = useState<{
    label: string;
    items: readonly MenuItem[];
    at: MenuPlace;
  } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const [muting, setMuting] = useState<{ chat: ChatRow; part: Part } | null>(
    null,
  );
  /** Opening it changes nothing. It names what the row shows now, not later. */
  const openMenu = (item: Item | undefined, at: MenuPlace) => {
    const part = item?.type === 'chat' && partOf(parts, item);
    if (!part) return;
    const { chat } = item;
    const items = chatItems(chat, part, () => setMuting({ chat, part }));
    if (items.length) setMenu({ label: 'Conversa', items, at });
  };
  /** Out of a search or the starred messages. */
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
    const page = Math.max(1, Math.floor(height / heights.chat) - 1);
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
    if (steps !== undefined) reveal(model.move(steps));
    else if (
      event.key === 'Enter' &&
      // Held since a menu, it is still for the menu.
      !event.repeat &&
      (inBox || event.target === search.current)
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

  const [first, end] = between(layout, top - step, top + height + 2 * step);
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
    active >= first && active < end ? `item-${active}` : undefined;
  const isOpened = (item: Item) =>
    item.type === 'chat'
      ? !!opened &&
        item.account === opened.account &&
        item.chat.jids.includes(opened.jid) &&
        !(model.searchText && opened.messageId)
      : item.type === 'found' &&
        item.account === opened?.account &&
        item.found.jid === opened?.jid &&
        item.found.brief.id === opened.messageId;
  /** `others` corrects its place for the headings above it, and `above` is the top of its block. */
  const row = (item: Item, index: number, others: number, above: number) => {
    if (item.type === 'heading' || item.type === 'note') return null;
    const part = partOf(parts, item);
    if (!part) return null;
    return (
      <div
        key={item.key}
        id={`item-${index}`}
        className={classOf(item, index === active)}
        role="option"
        aria-selected={isOpened(item)}
        aria-setsize={count}
        aria-posinset={index + 1 + others}
        style={{
          top: layout.tops[index]! - above,
          height: heights[item.type],
        }}
        onClick={() => pick(item)}
        onContextMenu={(event) => {
          event.preventDefault();
          openMenu(item, { x: event.clientX, y: event.clientY });
        }}
      >
        {item.type === 'chat' ? (
          <>
            <Chat
              chat={item.chat}
              part={part}
              opened={item.account === opened?.account ? opened : null}
              waiting={item.waiting === true}
            />
            {several && <Whose part={part} />}
            {/* Only for the mouse: its name would join the name of the row. */}
            <button
              type="button"
              className="more"
              tabIndex={-1}
              title="Abrir menu da conversa"
              aria-hidden="true"
              onClick={(event) => {
                event.stopPropagation();
                const { left, bottom } =
                  event.currentTarget.getBoundingClientRect();
                openMenu(item, { x: left, y: bottom });
              }}
            >
              <Icon name="menu" />
            </button>
          </>
        ) : (
          <>
            <FoundMessage found={item.found} model={part.model} />
            {several && <Whose part={part} />}
          </>
        )}
      </div>
    );
  };
  return (
    <section className="list" aria-label="Conversas" onKeyDown={onKeyDown}>
      <Heading
        parts={parts}
        starred={model.starred}
        onBack={leave}
        onOptions={(at) =>
          setMenu({
            label: 'Mais opções',
            items: [
              {
                icon: 'star',
                label: 'Mensagens favoritas',
                run: () => {
                  model.showStarred();
                  box.current?.focus();
                },
              },
            ],
            at,
          })
        }
      />
      {!model.starred && (
        <>
          <div className="search">
            <Icon name="search" />
            <input
              ref={search}
              type="text"
              role="combobox"
              aria-label="Pesquisar conversas e mensagens"
              aria-controls="chats"
              aria-expanded="true"
              aria-autocomplete="list"
              aria-activedescendant={activeId}
              placeholder="Pesquisar"
              autoComplete="off"
              spellCheck={false}
              value={model.query}
              onChange={(event) => model.search(event.target.value)}
            />
            {model.query && (
              <button
                type="button"
                aria-label="Limpar pesquisa"
                onClick={() => {
                  model.search('');
                  search.current?.focus();
                }}
              >
                <Icon name="close" />
              </button>
            )}
          </div>
          <div className="filters" role="group" aria-label="Filtros">
            {filters.map(([filter, name]) => (
              <button
                key={filter}
                type="button"
                aria-pressed={!model.searchText && model.filter === filter}
                onClick={() => model.choose(filter)}
              >
                {name}
                {filter === 'unread' && unread.count > 0 && (
                  <span className="number">{unreadText(unread)}</span>
                )}
              </button>
            ))}
          </div>
        </>
      )}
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
        className="rows"
        role="listbox"
        aria-label={
          model.starred
            ? 'Mensagens favoritas'
            : model.searchText
              ? 'Resultados'
              : 'Conversas'
        }
        aria-activedescendant={activeId}
        tabIndex={0}
        onScroll={(event) => {
          model.scrolled(event.currentTarget.scrollTop);
          setTop(floor(event.currentTarget.scrollTop));
        }}
      >
        <div className="all" style={{ height: layout.tops.at(-1) }}>
          {items.slice(first, end).map((item, offset) =>
            item.type === 'heading' || item.type === 'note' ? (
              <div
                key={item.key}
                className={
                  item.type === 'heading' && item.waiting
                    ? 'heading waiting'
                    : item.type
                }
                role="presentation"
                style={{
                  top: layout.tops[first + offset],
                  height: heights[item.type],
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
                  className="block"
                  role="group"
                  aria-label={name ?? undefined}
                  style={{ top, height: layout.tops[last]! - top }}
                >
                  {items
                    .slice(start, Math.min(end, last))
                    .map((item, offset) =>
                      row(item, start + offset, before - from, top),
                    )}
                </div>
              );
            })}
        </div>
      </div>
      {menu && (
        <Menu
          label={menu.label}
          items={menu.items}
          at={menu.at}
          onClose={closeMenu}
        />
      )}
      {muting && (
        <Muting
          onMute={(lasts) => {
            const { account, mutes, doing } = muting.part;
            void mutes.set(account.account, muting.chat.jids, lasts, doing);
          }}
          onClose={() => setMuting(null)}
        />
      )}
    </section>
  );
}

/** Whose list this is, and what else it can show. */
function Heading({
  parts,
  starred,
  onBack,
  onOptions,
}: {
  parts: readonly Part[];
  starred: boolean;
  onBack: () => void;
  onOptions: (at: MenuPlace) => void;
}) {
  const [{ account }] = parts as [Part];
  const several = parts.length > 1;
  const name = several ? 'Todas' : account.name;
  return (
    <header>
      {starred && (
        <button type="button" aria-label="Voltar às conversas" onClick={onBack}>
          <Icon name="back" />
        </button>
      )}
      <div>
        <h1>{starred ? 'Mensagens favoritas' : name}</h1>
        {starred ? (
          <p>{name}</p>
        ) : several ? (
          <p>{parts.length} contas</p>
        ) : (
          <p title={account.host ?? undefined}>
            {formatPhone(`+${account.account}`)}
          </p>
        )}
      </div>
      {!starred && (
        <button
          type="button"
          aria-label="Mais opções"
          aria-haspopup="menu"
          onClick={(event) => {
            const { left, bottom } =
              event.currentTarget.getBoundingClientRect();
            onOptions({ x: left, y: bottom });
          }}
        >
          <Icon name="options" />
        </button>
      )}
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

function chatItems(
  chat: ChatRow,
  { account, model, doing, mutes }: Part,
  /** Asks for how long. */
  onMute: () => void,
): MenuItem[] {
  const online = account.status === 'connected' && !!account.online;
  const items: MenuItem[] = [];
  const { phone } = chat;
  const mark = (command: Mark, value: boolean) => () =>
    // The row also shows what became of it when nothing changed.
    void doing.mark(chat, command, value, online).then(() => model.change());
  const pinned = chat.pinnedAt !== null;
  // An archived chat takes none.
  const pins: MenuItem[] =
    writable(chat.jid) && chat.archived !== true
      ? [
          {
            icon: pinned ? 'unpin' : 'pin',
            label: pinned ? 'Desafixar conversa' : 'Fixar conversa',
            run: () =>
              void doing.pin(chat, !pinned, online, () => model.change()),
          },
        ]
      : [];
  const muted = mutes.has(account.account, chat.jids);
  // Of this app alone, so it needs no connection.
  const sounds: MenuItem[] = writable(chat.jid)
    ? [
        {
          icon: muted ? 'bell' : 'muted',
          label: muted
            ? 'Reativar som das notificações'
            : 'Silenciar notificações',
          run: muted
            ? () => void mutes.set(account.account, chat.jids, null, doing)
            : onMute,
        },
      ]
    : [];
  // Without the newest incoming message there is nothing to guard with.
  if (writable(chat.jid) && chat.latestIncoming !== undefined) {
    const read = chat.unread !== false;
    const archive = chat.archived !== true;
    items.push(
      {
        icon: archive ? 'archive' : 'unarchive',
        label: archive ? 'Arquivar' : 'Desarquivar',
        run: mark('archive', archive),
      },
      ...pins,
      ...sounds,
      {
        icon: read ? 'opened' : 'unopened',
        label: read ? 'Marcar como lida' : 'Marcar como não lida',
        run: mark('mark-read', read),
      },
    );
  } else items.push(...pins, ...sounds);
  if (phone && !chat.conflict)
    items.push({
      icon: 'copy',
      label: 'Copiar número',
      run: () => void copyText(phone, doing),
    });
  return items;
}

/** Without a name, the identifier is only in the hint: it tells two of them apart. */
function Title({
  jid,
  title,
  named,
}: {
  jid: string;
  title: string;
  named: boolean;
}) {
  return named ? (
    <bdi className="title">{title}</bdi>
  ) : (
    <bdi className="title unnamed" title={jid}>
      {title}
    </bdi>
  );
}

/** One is sent, two are delivered, two in color are read. */
function Tick({ status }: { status: number | null }) {
  const known: Record<number, [IconName, string, string?]> = {
    0: ['alert', 'Não enviada', 'bad'],
    1: ['clock', 'Enviando'],
    2: ['sent', 'Enviada'],
    3: ['delivered', 'Entregue'],
  };
  if (status === null || status < 0) return null;
  const [name, label, tone = ''] = known[status] ?? [
    'delivered',
    'Lida',
    'read',
  ];
  return <Icon name={name} label={label} tone={tone} />;
}

/** How many messages are unread, or only that some are. */
function UnreadMark({ messages }: { messages: Unread | null }) {
  if (!messages)
    return <span className="mark" role="img" aria-label="Não lida" />;
  const { count, more } = messages;
  const words = count > 1 || more ? 'mensagens não lidas' : 'mensagem não lida';
  return (
    <span
      className="mark counted"
      role="img"
      aria-label={`${count}${more ? ' ou mais' : ''} ${words}`}
    >
      {unreadText(messages)}
    </span>
  );
}

function Chat({
  chat,
  part: { account, model, writing, shipping, mutes },
  opened,
  waiting,
}: {
  chat: ChatRow;
  part: Part;
  /** The chat on screen, when it is of the same account. */
  opened: Opened | null;
  /** The person waits for an answer. */
  waiting: boolean;
}) {
  const { jid, title, named } = chat;
  const line = model.previewOf(chat);
  const left = useSyncExternalStore(writing.subscribe, () =>
    writing.left(chat.jids),
  );
  const muted = useSyncExternalStore(mutes.subscribe, () =>
    mutes.has(account.account, chat.jids),
  );
  const recorded = useSyncExternalStore(recordings.subscribe, () =>
    recordings.waits(account.account, chat.jids),
  );
  const refused = useSyncExternalStore(shipping.subscribe, () =>
    shipping.refusedVoice(chat.jids),
  );
  // The open chat shows its own text box.
  const open = !!opened && chat.jids.includes(opened.jid);
  const draft = open ? null : left;
  const unread = chat.unread === true;
  return (
    <>
      <Avatar jid={jid} name={named ? title : null} />
      <Title jid={jid} title={title} named={named} />
      <time>{listTime(chat.shownAt, model.now)}</time>
      {(recorded || refused) && !open ? (
        <span className="preview">
          <span className={refused ? 'draft bad' : 'draft'}>
            {refused ? 'Não enviada:' : 'Rascunho:'}
          </span>
          <Icon name="audio" />
          <bdi>Áudio</bdi>
        </span>
      ) : draft ? (
        <span className="preview">
          <span className={draft.refused ? 'draft bad' : 'draft'}>
            {draft.refused ? 'Não enviada:' : 'Rascunho:'}
          </span>
          <bdi>{oneLine(draft.text)}</bdi>
        </span>
      ) : (
        <span className={line.note ? 'preview note-text' : 'preview'}>
          {line.agent && (
            <Icon name="agent" label="Enviada por um agente" tone="agent" />
          )}
          <Tick status={tickOf(line.status, jid, account.readReceipts)} />
          {line.icon && <Icon name={line.icon} />}
          <bdi>
            <Spans spans={line.text} />
          </bdi>
        </span>
      )}
      {(waiting || unread || muted || chat.pinnedAt !== null) && (
        <span className="marks">
          {waiting && <Wait since={chat.saidAt!} />}
          {muted && <Icon name="muted" label="Silenciada" />}
          {chat.pinnedAt !== null && <Icon name="pin" label="Fixada" />}
          {unread && <UnreadMark messages={chat.unreadMessages} />}
        </span>
      )}
    </>
  );
}

function FoundMessage({ found, model }: { found: FoundRow; model: ListModel }) {
  const { jid, brief, text, query } = found;
  const { title, named, archived } = model.chatOf(jid);
  return (
    <>
      <Title jid={jid} title={title} named={named} />
      <time>{listTime(brief.timestamp, model.now)}</time>
      <Found
        brief={brief}
        text={text}
        query={query}
        name={model.people.mentioned}
        author={model.authorOf(found)}
      />
      {archived && (
        <span className="filed">
          <Icon name="archive" /> arquivada
        </span>
      )}
    </>
  );
}

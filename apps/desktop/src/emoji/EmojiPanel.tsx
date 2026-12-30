import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { KeyboardEvent, SyntheticEvent } from 'react';
import { Floating } from '../actions/Floating.tsx';
import type { MenuPlace } from '../actions/Floating.tsx';
import { composing } from '../conversation/typing.ts';
import { Icon } from '../list/icons.tsx';
import type { IconName } from '../list/icons.tsx';
import { useBook } from './book.ts';
import { Drawing } from './Drawing.tsx';
import { find, toned, tonesOf } from './emojis.ts';
import type { Emoji } from './emojis.ts';
import { drawnIn, sectionAt, step, topsOf } from './grid.ts';
import type { Cursor, Shape } from './grid.ts';
import { useUsed } from './used.ts';
import type { Kind } from './used.ts';
import './emoji.css';

const icons: readonly IconName[] = [
  'clock',
  'smile',
  'paw',
  'cup',
  'ball',
  'car',
  'bulb',
  'shapes',
  'flag',
];
const skins = [
  'sem tom',
  'pele clara',
  'pele morena clara',
  'pele morena',
  'pele morena escura',
  'pele escura',
];
const nameOfTones = (tones: string): string =>
  Array.from(tones || '0', (tone) => skins[Number(tone)]).join(' e ');

/** One to choose, in the skin that it shows. */
type Cell = { emoji: Emoji; text: string };
type Part = { title: string; cells: readonly Cell[] };

const idOf = ({ section, index }: Cursor): string =>
  `emoji-${section}-${index}`;
/** Which one an event is about. */
function cellOf({ target }: SyntheticEvent): {
  element: HTMLElement;
  at: Cursor;
} | null {
  const element = (target as Element).closest<HTMLElement>('[id^=emoji-]');
  if (!element) return null;
  const [, section, index] = element.id.split('-').map(Number);
  return { element, at: { section: section!, index: index! } };
}

/** Over the middle of an emoji, or under it when there is no room: the search stays in sight. */
function putOver(box: HTMLElement, cell: HTMLElement): void {
  const whole = box.offsetParent!;
  const { x, y, height: all } = whole.getBoundingClientRect();
  const search = whole.querySelector('.search')!.getBoundingClientRect();
  const { left, right, top, bottom } = cell.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height, style } = box;
  const middle = (left + right - width) / 2;
  const over = top - height;
  style.left = `${Math.max(search.left, Math.min(middle, search.right - width)) - x}px`;
  style.top = `${over >= search.bottom ? over - y : Math.min(bottom - y, all - height)}px`;
}

/** One is at the height of the other, at least in part. */
function touches(one: HTMLElement, other: HTMLElement): boolean {
  const { top, bottom } = one.getBoundingClientRect();
  const { top: from, bottom: to } = other.getBoundingClientRect();
  return bottom > from && top < to;
}

/** The emoji of one section that are near what is seen: all of them take a while to draw. */
const Cells = memo(function Cells({
  section,
  cells,
  first,
  end,
  shape,
  height,
  cursor,
}: {
  section: number;
  cells: readonly Cell[];
  first: number;
  end: number;
  shape: Shape;
  height: number;
  /** The one that the keyboard is at, if it is here. */
  cursor: number | null;
}) {
  const { columns, cell } = shape;
  return (
    <div
      className="cells"
      style={{
        height,
        paddingTop: (first / columns) * cell,
        gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
      }}
    >
      {cells.slice(first, end).map(({ emoji, text }, at) => {
        const index = first + at;
        return (
          <button
            key={text}
            type="button"
            role="option"
            id={idOf({ section, index })}
            className={emoji.skins && 'has-skins'}
            tabIndex={-1}
            aria-label={emoji.name}
            aria-selected={index === cursor}
          >
            <Drawing text={text} />
          </button>
        );
      })}
    </div>
  );
});

/** The skins of one emoji, over it. */
function Skins({
  emoji,
  text,
  over,
  onPick,
}: {
  emoji: Emoji;
  /** In the skin that it had. */
  text: string;
  over: HTMLElement;
  onPick: (tones: string) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    putOver(box.current!, over);
    box.current!.querySelector<HTMLElement>('[aria-pressed=true]')?.focus();
  }, [over]);
  const all = tonesOf(emoji);
  const wide = all.length > 6;
  return (
    <div
      ref={box}
      className={wide ? 'skins wide' : 'skins'}
      role="group"
      aria-label="Tons de pele"
      onKeyDown={(event) => {
        // Holding the key that opened them is one press.
        if (event.repeat && event.key === 'Enter') event.preventDefault();
        const buttons = [...event.currentTarget.querySelectorAll('button')];
        const now = buttons.indexOf(event.target as HTMLButtonElement);
        // The one without a skin has a line of its own.
        const by = {
          ArrowRight: 1,
          ArrowLeft: -1,
          ArrowDown: wide ? (now ? 5 : 1) : 0,
          ArrowUp: wide ? (now > 5 ? -5 : -now) : 0,
        }[event.key];
        if (by === undefined) return;
        event.preventDefault();
        buttons[now + by]?.focus();
      }}
    >
      {all.map((tones) => (
        <button
          key={tones}
          type="button"
          aria-label={nameOfTones(tones)}
          title={nameOfTones(tones)}
          aria-pressed={toned(emoji, tones) === text}
          onClick={() => onPick(tones)}
        >
          <Drawing text={toned(emoji, tones)} />
        </button>
      ))}
    </div>
  );
}

/**
 * Every emoji, by section and by name. A click, or Enter, chooses one, and whoever opened it says
 * what comes of that. Esc and a click elsewhere close it.
 */
export function EmojiPanel({
  kind,
  uses = true,
  at,
  onPick,
  onClose,
}: {
  kind: Kind;
  /** Whether what is chosen is used now, and so is one of late the next time. */
  uses?: boolean;
  at: MenuPlace;
  onPick: (text: string) => void;
  onClose: () => void;
}) {
  const book = useBook(true);
  const { used, tones, keep } = useUsed(kind);
  // What is used now shows the next time: nothing moves under the mouse.
  const [late] = useState(used);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const [shape, setShape] = useState<Shape | null>(null);
  /** The first row on screen, and how many there are. */
  const [seen, setSeen] = useState({ row: 0, rows: 0 });
  const [now, setNow] = useState(0);
  /** The skins that show, and over what. */
  const [skinned, setSkinned] = useState<{
    cell: Cell;
    over: HTMLElement;
    /** How far down the emoji were. */
    top: number;
  } | null>(null);
  /** The section that was gone to comes from its side. */
  const [turn, setTurn] = useState<{ count: number; way?: 'up' | 'down' }>({
    count: 0,
  });
  const area = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const said = useRef<HTMLDivElement>(null);
  /** The arrows are going through the emoji, and not through what was typed. */
  const going = useRef(false);
  const done = useRef(false);
  /** The section to go to once the search is gone. */
  const wanted = useRef<number | null>(null);
  const small = kind === 'emojiReacted';
  const looking = query.trim() !== '';

  const parts = useMemo((): readonly Part[] => {
    if (!book) return [];
    const cell = (emoji: Emoji): Cell => ({
      emoji,
      text: toned(emoji, tones[emoji.text] ?? ''),
    });
    if (looking) {
      const cells = find(book, query, late).map(cell);
      const title = `${cells.length} resultado${cells.length === 1 ? '' : 's'}`;
      return [{ title, cells }];
    }
    return [
      {
        title: small ? 'Reações recentes' : 'Recentes',
        cells: late.flatMap((text) => {
          const emoji = book.of(text);
          return emoji ? [{ emoji, text }] : [];
        }),
      },
      ...book.sections.map(({ title, emoji }) => ({
        title,
        cells: emoji.map(cell),
      })),
    ];
  }, [book, looking, query, late, tones, small]);
  const counts = parts.map(({ cells }) => cells.length);
  const tops = shape ? topsOf(counts, shape) : [];
  // Until one was used, the first section is empty.
  const current = Math.max(now, late.length ? 0 : 1);

  // Its width stays while it is open: a window of another size closes it.
  useLayoutEffect(() => {
    const { clientWidth, clientHeight } = area.current!;
    const style = getComputedStyle(area.current!);
    const px = (name: string) => parseFloat(style.getPropertyValue(name));
    const cell = px('--emoji-cell');
    const room = clientWidth - px('padding-left') - px('padding-right');
    setShape({
      cell,
      heading: px('--emoji-heading'),
      columns: Math.floor(room / cell),
    });
    setSeen({ row: 0, rows: Math.ceil(clientHeight / cell) });
  }, []);
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || composing(event)) return;
      // Before anyone else, also with the keyboard in the text of the message.
      event.preventDefault();
      event.stopPropagation();
      if (!skinned) return onClose();
      setSkinned(null);
      input.current!.focus();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () =>
      window.removeEventListener('keydown', onKey, { capture: true });
  }, [skinned, onClose]);

  /** Shows the name of one, or of none. */
  const say = (cell: HTMLElement | null) => {
    const box = said.current!;
    box.classList.toggle('shown', !!cell);
    if (!cell) return;
    box.textContent = cell.ariaLabel;
    putOver(box, cell);
  };
  useLayoutEffect(() => {
    if (cursor && going.current) say(document.getElementById(idOf(cursor)));
  }, [cursor]);

  const scrollTo = (top: number) => {
    area.current!.scrollTop = top;
    onScroll();
  };
  const onScroll = () => {
    if (!shape) return;
    const { scrollTop } = area.current!;
    const row = Math.floor(scrollTop / shape.cell);
    setSeen((before) => (before.row === row ? before : { ...before, row }));
    setNow(sectionAt(tops, scrollTop));
  };
  const goTo = (section: number) => {
    setTurn({ count: turn.count + 1, way: section < current ? 'up' : 'down' });
    setCursor(null);
    say(null);
    scrollTo(tops[section]!);
  };
  // The sections come back before one of them is gone to: what was found is shorter.
  useLayoutEffect(() => {
    const section = wanted.current;
    if (section === null || looking) return;
    wanted.current = null;
    goTo(section);
  });
  const open = (section: number) => {
    if (!looking) return goTo(section);
    wanted.current = section;
    look('');
  };
  const look = (query: string) => {
    going.current = false;
    setQuery(query);
    // Enter chooses the first one that is found.
    setCursor(query.trim() ? { section: 0, index: 0 } : null);
    setSkinned(null);
    say(null);
    area.current!.scrollTop = 0;
    setSeen({ ...seen, row: 0 });
    setNow(sectionAt(query.trim() ? [0, 1] : tops, 0));
  };
  /** Scrolls to one, as little as it takes to see it whole. */
  const bring = ({ section, index }: Cursor) => {
    const { columns, cell, heading } = shape!;
    const { scrollTop, clientHeight } = area.current!;
    const row = Math.floor(index / columns);
    const bottom = tops[section]! + heading + (row + 1) * cell;
    // The first row comes with the words over it, if both fit.
    const alone = row > 0 || clientHeight < heading + cell;
    const top = alone ? bottom - cell : tops[section]!;
    scrollTo(Math.min(top, Math.max(scrollTop, bottom - clientHeight)));
  };
  const move = (key: string) => {
    if (!shape || !counts.some(Boolean)) return;
    const at = cursor
      ? step(counts, shape.columns, cursor, key)
      : { section: looking ? 0 : current, index: 0 };
    going.current = true;
    setCursor(at);
    bring(at);
  };
  const pick = ({ emoji, text }: Cell, tones?: string) => {
    // A reaction leaves at once, and only one.
    if (small && done.current) return;
    done.current = true;
    const chosen = tones === undefined ? text : toned(emoji, tones);
    setSkinned(null);
    const skin = tones === undefined ? undefined : { of: emoji.text, tones };
    if (uses || skin) keep(chosen, skin, uses);
    onPick(chosen);
  };
  const showSkins = (at: Cursor, over: HTMLElement) => {
    const cell = parts[at.section]!.cells[at.index]!;
    if (cell.emoji.skins)
      setSkinned({ cell, over, top: area.current!.scrollTop });
    say(null);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    event.stopPropagation();
    const { key, shiftKey, ctrlKey, metaKey, altKey } = event;
    if (composing(event.nativeEvent) || ctrlKey || metaKey || altKey) return;
    const writing = event.target === input.current;
    if (key === 'Tab') {
      event.preventDefault();
      setSkinned(null);
      (writing
        ? event.currentTarget.querySelector<HTMLElement>('[tabindex="0"]')
        : input.current)!.focus();
    } else if (!writing) return;
    else if (key === 'Enter') {
      event.preventDefault();
      // Holding the key is one press.
      if (event.repeat || !cursor) return;
      const cell = parts[cursor.section]?.cells[cursor.index];
      if (!cell) return;
      const element = document.getElementById(idOf(cursor));
      // One that was scrolled away comes back first: only what is seen is chosen.
      if (!element || !touches(element, area.current!)) bring(cursor);
      else if (shiftKey) showSkins(cursor, element);
      else pick(cell);
    } else if (
      /^Arrow(Up|Down)$/.test(key) ||
      (/^Arrow/.test(key) && !shiftKey && (going.current || !query))
    ) {
      event.preventDefault();
      move(key);
    }
  };

  // Some rows more than are seen, and by fours, so that few scrolls draw again.
  const first = Math.floor(seen.row / 4) * 4 - 4;
  const range = shape
    ? ([first * shape.cell, (first + seen.rows + 12) * shape.cell] as const)
    : null;
  return (
    <Floating
      role="dialog"
      label="Emojis"
      className={small ? 'emojis small' : 'emojis'}
      at={at}
      // In the text box, it is over what scrolls and beside what does not.
      stays={!small}
      onClose={onClose}
      onKey={() => {}}
    >
      <div
        className="whole"
        onKeyDown={onKeyDown}
        // The keyboard stays where it is: in the search, or in the text of the message.
        onMouseDown={(event) => {
          if (event.target !== input.current) event.preventDefault();
        }}
      >
        <div className="tabs" role="tablist">
          {icons.map((icon, section) => {
            const title =
              book?.sections[section - 1]?.title ?? (section ? '' : 'Recentes');
            const chosen = !looking && section === current;
            return (
              <button
                key={icon}
                type="button"
                className="only-icon"
                role="tab"
                aria-label={title}
                title={title}
                aria-selected={chosen}
                tabIndex={section === current ? 0 : -1}
                disabled={!book || (!section && !late.length)}
                onKeyDown={({ key, currentTarget }) => {
                  const by = { ArrowRight: 1, ArrowLeft: -1 }[key];
                  const tabs = currentTarget.parentElement!.children;
                  const next = tabs[section + (by ?? 0)] as HTMLButtonElement;
                  if (!by || next?.tagName !== 'BUTTON' || next.disabled)
                    return;
                  open(section + by);
                  next.focus();
                }}
                onClick={() => open(section)}
              >
                <Icon name={icon} />
              </button>
            );
          })}
          <i hidden={looking} style={{ translate: `${current * 100}%` }} />
        </div>
        <div className="search">
          <Icon name="search" />
          <input
            ref={input}
            type="text"
            role="searchbox"
            aria-label="Buscar emoji"
            placeholder="Buscar"
            autoComplete="off"
            spellCheck={false}
            aria-controls="emoji"
            aria-activedescendant={cursor ? idOf(cursor) : undefined}
            value={query}
            onChange={(event) => look(event.target.value)}
          />
          {query && (
            <button
              type="button"
              className="only-icon"
              aria-label="Limpar busca"
              tabIndex={-1}
              onClick={() => {
                look('');
                input.current!.focus();
              }}
            >
              <Icon name="close" />
            </button>
          )}
        </div>
        <div
          ref={area}
          id="emoji"
          className="grid"
          role="listbox"
          aria-label="Emojis"
          onScroll={() => {
            onScroll();
            // The scroll that brought the emoji back can be told after they opened.
            if (skinned && area.current!.scrollTop !== skinned.top) {
              setSkinned(null);
              input.current!.focus();
            }
            if (!going.current) say(null);
          }}
          onPointerOver={(event) => {
            if (!skinned && !going.current) say(cellOf(event)?.element ?? null);
          }}
          onPointerMove={({ movementX, movementY }) => {
            // What scrolls under a mouse that stands still moves nothing.
            if (movementX || movementY) going.current = false;
          }}
          onPointerLeave={() => say(null)}
          onClick={(event) => {
            const at = cellOf(event)?.at;
            // The right button, or Ctrl on a Mac, shows the skins, and can end as a click too.
            if (at && !event.ctrlKey && !event.buttons)
              pick(parts[at.section]!.cells[at.index]!);
          }}
          onContextMenu={(event) => {
            const found = cellOf(event);
            if (found) showSkins(found.at, found.element);
          }}
        >
          <div key={turn.count} data-way={turn.way}>
            {range &&
              parts.map(({ title, cells }, section) => {
                if (!cells.length) return null;
                const [first, end] = drawnIn(
                  cells.length,
                  tops[section]!,
                  range,
                  shape!,
                );
                return (
                  <div key={title} role="group" aria-label={title}>
                    <h4 role={looking ? 'status' : undefined}>{title}</h4>
                    <Cells
                      section={section}
                      cells={cells}
                      first={first}
                      end={end}
                      shape={shape!}
                      height={
                        tops[section + 1]! - tops[section]! - shape!.heading
                      }
                      cursor={cursor?.section === section ? cursor.index : null}
                    />
                  </div>
                );
              })}
          </div>
          {looking && !counts[0] && book && (
            <p className="none" role="status">
              Nenhum emoji para “{query.trim()}”
            </p>
          )}
        </div>
        <div ref={said} className="said" aria-hidden="true" />
        {skinned && (
          <Skins
            emoji={skinned.cell.emoji}
            text={skinned.cell.text}
            over={skinned.over}
            onPick={(tones) => pick(skinned.cell, tones)}
          />
        )}
      </div>
    </Floating>
  );
}

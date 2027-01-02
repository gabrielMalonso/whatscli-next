import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { mac } from '../../conversation/typing.ts';
import { IconButton } from '../../list/IconButton.tsx';
import { goesWhole, useScene } from '../../media/scene.tsx';
import { hearZoom } from '../enlarge.ts';
import { hearScroll } from '../keys.ts';
import { Book } from './book.ts';
import type { Trouble } from './book.ts';
import { Find } from './Find.tsx';
import { Glide, showTurned, still } from './glide.ts';
import { whenLanded } from './landing.ts';
import type { Stage } from './landing.ts';
import { Layout, scaleOf } from './layout.ts';
import type { Fit, Place, Room, Size } from './layout.ts';
import { Leaves } from './Leaves.tsx';
import { Search } from './search.ts';
import type { Hit } from './search.ts';
import { hearSelection, isSelecting } from './selection.ts';
import { Sheet } from './Sheet.tsx';
import { Words } from './Words.tsx';
import './pdf.css';

/** How many pages say their size at a time. */
const together = 50;

/** The size of each page. A broken one takes that of the first. */
async function sizesOf(book: Book, first: Size): Promise<Size[]> {
  const sizes: Size[] = [];
  while (sizes.length < book.count) {
    const length = Math.min(together, book.count - sizes.length);
    const some = Array.from({ length }, (_, index) =>
      book.sizeOf(sizes.length + index).catch(() => first),
    );
    sizes.push(...(await Promise.all(some)));
  }
  return sizes;
}

/** A PDF, from its bytes: its pages, and under them what the person can do with them. */
export function Pages({
  blob,
  isWide,
  beside,
  onTrouble,
}: {
  blob: Blob;
  /** The small pages fit beside the others. */
  isWide: boolean;
  /** What has their room until it is open. */
  beside: ReactNode;
  onTrouble: (trouble: Trouble) => void;
}) {
  const [open, setOpen] = useState<{ book: Book; sizes: Size[] } | null>(null);
  const [lost, lose] = useReducer(() => true, false);
  useEffect(() => {
    let here = true;
    const { opened, close } = Book.open(blob, lose);
    const read = async () => {
      const book = await opened;
      const first = await book.sizeOf(0);
      if (!here) return;
      setOpen({
        book,
        sizes: Array.from({ length: book.count }, () => first),
      });
      // The first page does not wait for the others, which almost always have its size.
      const sizes = await sizesOf(book, first);
      const other = ({ width, height }: Size) =>
        width !== first.width || height !== first.height;
      if (here && sizes.some(other)) setOpen({ book, sizes });
    };
    read().catch((error: unknown) => {
      if (here) onTrouble(Book.troubleOf(error));
    });
    return () => {
      here = false;
      close();
    };
  }, [blob, onTrouble]);
  return open ? (
    <Reader {...open} isWide={isWide} lost={lost} onLost={lose} />
  ) : (
    <>
      {beside}
      <span
        className="loading"
        role="status"
        aria-label="Carregando"
        // Once the blank paper is in its place, and not at all for a PDF that opens before.
        style={{
          animation:
            'media-loading 1s linear infinite, motion-show var(--time-photo) var(--time-photo) backwards',
        }}
      />
    </>
  );
}

/** What stays where it is on screen while the size changes. */
type Held = {
  place: ReturnType<Layout['placeOf']>;
  /** From the corner of the area. */
  x: number;
  y: number;
};

function Reader({
  book,
  sizes: papers,
  isWide,
  lost,
  onLost,
}: {
  book: Book;
  sizes: readonly Size[];
  isWide: boolean;
  lost: boolean;
  onLost: () => void;
}) {
  const { takeOut } = useScene();
  const areaRef = useRef<HTMLDivElement>(null);
  const footRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [room, setRoom] = useState<(Room & { top: number }) | null>(null);
  const [fit, setFit] = useState<Fit>('start');
  const [turns, setTurns] = useState(0);
  /** Whether the person wants the small pages. Until they say it, the window does. */
  const [chosen, choose] = useState<boolean | null>(null);
  const aside = chosen ?? (isWide && book.count > 1);
  /** Where the blank paper is, which alone moves as this opens. The pages take its place. */
  const [stage, setStage] = useState<Stage>('grows');
  /** A page is drawn. The small ones wait for it, and for its place. */
  const [isDrawn, setDrawn] = useReducer(() => true, false);
  /** The first and the last page near the screen, and the one being read. */
  const [near, setNear] = useState('0 0 0');
  /** The pages where what is selected begins and ends. */
  const [ends, setEnds] = useState('');
  const [finds, setFinds] = useState(false);
  const [uncopied, setUncopied] = useState(false);
  const [search] = useState(() => new Search(book.count, book.wordsOf));
  const found = useSyncExternalStore(search.subscribe, search.snapshot);
  const sizes = useMemo(
    () =>
      turns % 2
        ? papers.map(({ width, height }) => ({ width: height, height: width }))
        : papers,
    [papers, turns],
  );
  const scale = room ? scaleOf(fit, sizes, room) : 1;
  const layout = useMemo(
    () =>
      room &&
      new Layout(
        sizes.map(({ width, height }) => ({
          width: width * scale,
          height: height * scale,
        })),
        room,
      ),
    [sizes, room, scale],
  );
  const [first, last, current] = near.split(' ').map(Number) as [
    number,
    number,
    number,
  ];

  /** Before the next drawing, which many steps of the wheel can come before. */
  const wantedRef = useRef(scale);
  const drawnRef = useRef<Layout>(null);
  /** With its fractions, which the area takes away: many steps would add up. */
  const atRef = useRef({ left: 0, top: 0 });
  const heldRef = useRef<Held>(null);
  const [glide] = useState(() => new Glide());
  const isGlidingRef = useRef(false);
  /** Ends what a key still moves. */
  const stopRef = useRef(() => {});

  /** While they glide, also those that were near, which can still be leaving the screen. */
  const look = () => {
    const { clientHeight: view } = areaRef.current!;
    const { top } = atRef.current;
    if (!layout) return;
    const from = layout.at(top - view / 2);
    const to = layout.at(top + view * 1.5);
    // Not all of the pages up to one that is far.
    const stay = isGlidingRef.current && from <= last + 1 && to >= first - 1;
    setNear(
      [
        stay ? Math.min(first, from) : from,
        stay ? Math.max(last, to) : to,
        layout.readAt(top, view),
      ].join(' '),
    );
  };
  const moveTo = (left: number, top: number) => {
    const area = areaRef.current!;
    area.scrollTo(left, top);
    const near = (is: number, was: number) =>
      Math.abs(is - was) < 1 ? was : is;
    atRef.current = {
      left: near(area.scrollLeft, left),
      top: near(area.scrollTop, top),
    };
  };
  const onScroll = () => {
    const { scrollLeft, scrollTop } = areaRef.current!;
    const { left, top } = atRef.current;
    if (Math.abs(scrollLeft - left) >= 1 || Math.abs(scrollTop - top) >= 1)
      atRef.current = { left: scrollLeft, top: scrollTop };
    look();
  };
  const holdAt = (drawn: Layout, x: number, y: number): Held => {
    const { left, top } = atRef.current;
    const from = room?.top ?? 0;
    return { place: drawn.placeOf(left + x, top + y - from), x, y };
  };
  /** Around the pointer, which the pages follow at once, or the middle, or with a page at the top. */
  const zoomTo = (next: Fit, at?: MouseEvent, page?: number) => {
    const area = areaRef.current!;
    const drawn = drawnRef.current;
    if (!drawn || !room) return;
    const { left, top } = area.getBoundingClientRect();
    const inner = (area.clientWidth - room.width) / 2;
    const held = at
      ? holdAt(drawn, at.clientX - left - inner, at.clientY - top)
      : holdAt(drawn, room.width / 2, area.clientHeight / 2);
    if (page !== undefined)
      Object.assign(held, {
        place: { page, across: 0.5, down: 0 },
        y: room.top,
      });
    wantedRef.current = scaleOf(next, sizes, room);
    // The same size draws nothing again, and what comes later would go back to this place.
    heldRef.current = wantedRef.current === scale ? null : held;
    if (!at && heldRef.current) glide.hold(area, drawn);
    setFit(next);
  };
  const zoomBy = (factor: number, at?: MouseEvent) =>
    zoomTo(factor === 0 ? 'start' : wantedRef.current * factor, at);
  const goTo = (page: number) => {
    stopRef.current();
    if (layout) moveTo(atRef.current.left, layout.boxOf(page).top);
    look();
  };
  /** Brings a hit to where it can be read, when it is not. */
  const show = useEffectEvent((hit: Hit, place: Place) => {
    const area = areaRef.current;
    if (!area || !layout || !room || search.snapshot().current !== hit) return;
    const { x, y } = layout.pointOf(place);
    const { left, top } = atRef.current;
    const { clientHeight: view } = area;
    const far = room.gap * 2;
    const down = y + room.top - top;
    const across = x - left;
    const isLow = down > view - footRef.current!.offsetHeight - far;
    stopRef.current();
    moveTo(
      across < far || across > room.width - far ? x - room.width / 2 : left,
      down < far || isLow ? y + room.top - view * 0.4 : top,
    );
    look();
  });
  const write = (typed: string) => {
    const { current: at } = search.snapshot();
    // On from the one on screen, or from what is being read.
    const start =
      at && at.page >= first && at.page <= last
        ? at
        : { page: current, from: 0 };
    void search.write(typed, start);
  };
  const find = () => {
    setFinds(true);
    // It is there already, and this writes another one.
    inputRef.current?.focus();
    inputRef.current?.select();
  };
  const endFind = () => {
    setFinds(false);
    write('');
    areaRef.current!.focus({ preventScroll: true });
  };
  /** The other of the two sizes that fit. */
  const next =
    room && Math.abs(scale - scaleOf('width', sizes, room)) < 0.001
      ? 'page'
      : 'width';

  useLayoutEffect(() => {
    const area = areaRef.current!;
    const { rowGap, paddingTop, paddingBottom, paddingLeft } =
      getComputedStyle(area);
    const top = parseFloat(paddingTop);
    const observer = new ResizeObserver(() =>
      // Before the next drawing, or the pages would be out of their places in it.
      flushSync(() =>
        setRoom({
          width: area.clientWidth - 2 * parseFloat(paddingLeft),
          height: area.clientHeight - top - parseFloat(paddingBottom),
          gap: parseFloat(rowGap),
          top,
        }),
      ),
    );
    observer.observe(area);
    return () => observer.disconnect();
  }, []);

  const settle = useEffectEvent((layout: Layout) => {
    const area = areaRef.current!;
    const before = drawnRef.current;
    drawnRef.current = layout;
    wantedRef.current = scale;
    if (before) {
      const { place, x, y } =
        heldRef.current ?? holdAt(before, area.clientWidth / 2, room?.top ?? 0);
      heldRef.current = null;
      const point = layout.pointOf(place);
      moveTo(point.x - x, point.y - y + (room?.top ?? 0));
    } else whenLanded(area, setStage);
    isGlidingRef.current = glide.go(area);
    look();
    if (isGlidingRef.current)
      void still(area, true).then(() => {
        if (drawnRef.current !== layout) return;
        isGlidingRef.current = false;
        look();
      });
  });
  useLayoutEffect(() => {
    if (layout) settle(layout);
  }, [layout]);
  useLayoutEffect(() => glide.join(areaRef.current!), [glide, near]);

  const { current: hit, steps } = found;
  const placeOf = useEffectEvent((hit: Hit) =>
    book.placeOf(hit.page, hit.from, turns),
  );
  useEffect(() => {
    // The page can be a bad one, and then it stays where it is.
    if (hit)
      placeOf(hit).then(
        (place) => show(hit, place),
        () => {},
      );
  }, [hit, steps]);
  useEffect(() => () => search.stop(), [search]);

  const openFind = useEffectEvent(find);
  const closeFind = useEffectEvent(endFind);
  const isFinding = useEffectEvent(() => finds);
  const read = useEffectEvent(() => current);
  const zoom = useEffectEvent(zoomBy);
  const zoomAt = useEffectEvent(zoomTo);
  const moved = useEffectEvent(onScroll);
  useEffect(() => {
    const area = areaRef.current!;
    const listening = new AbortController();
    const { signal } = listening;
    hearZoom(
      area.closest('dialog')!,
      {
        isOn: false,
        zoomBy: (factor, at) => zoom(factor, at),
        zoomTo: (scale, at) => zoomAt(scale, at),
        move: () => {},
        stop: () => ({ scale: wantedRef.current }),
      },
      signal,
    );
    const onEnds = (pages: readonly number[]) => {
      setEnds(pages.join(' '));
      setUncopied(false);
    };
    const onUncopied = () => setUncopied(true);
    hearSelection(
      area,
      book,
      { onEnds, onLost: onUncopied, current: () => read() },
      signal,
    );
    const onKeyDown = (event: KeyboardEvent) => {
      const { key, ctrlKey, metaKey, altKey, shiftKey, target } = event;
      // Where there are other files beside this one, these go to them.
      if (key === 'ArrowLeft' || key === 'ArrowRight') {
        if (target === inputRef.current || isSelecting())
          event.stopImmediatePropagation();
        return;
      }
      if (key.toLowerCase() !== 'f' || altKey || shiftKey) return;
      if (ctrlKey === mac || metaKey !== mac) return;
      event.preventDefault();
      openFind();
    };
    window.addEventListener('keydown', onKeyDown, { signal, capture: true });
    // Esc. Before the viewer itself, which closes.
    const onCancel = (event: Event) => {
      if (!isFinding()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      closeFind();
    };
    const early = { signal, capture: true };
    area.closest('dialog')!.addEventListener('cancel', onCancel, early);
    // The event of the scroll comes later, and another size meanwhile would go back.
    stopRef.current = hearScroll(area, signal, () => moved());
    // Not from what the person went to meanwhile.
    if (document.activeElement?.matches('body, .viewer .shuts'))
      area.focus({ preventScroll: true });
    return () => listening.abort();
  }, [book]);

  /** After a click, the keys are of the pages again. Who came by the keyboard stays. */
  const giveBack = ({ detail }: { detail: number }) => {
    if (detail) areaRef.current!.focus({ preventScroll: true });
  };
  /** Those near the screen, and the ends of what is selected, which would be lost with them. */
  const drawn = Array.from(
    { length: last - first + 1 },
    (_, index) => first + index,
  );
  const shown = [
    ...new Set([...drawn, ...ends.split(' ').filter(Boolean).map(Number)]),
  ];
  shown.sort((one, other) => one - other);
  return (
    <>
      {aside && (
        <Leaves
          book={book}
          sizes={sizes}
          turns={turns}
          current={current}
          comes={chosen !== null}
          waits={!isDrawn || stage !== 'landed'}
          onGo={goTo}
          onLost={onLost}
        />
      )}
      <div
        ref={areaRef}
        className="pages"
        role="region"
        aria-label="Páginas"
        tabIndex={0}
        onScroll={onScroll}
      >
        {layout && (
          <div
            data-finds={finds}
            style={{ width: layout.width, height: layout.height }}
          >
            {shown.map((page) => {
              const { left, top, width, height } = layout.boxOf(page);
              return (
                <div
                  key={page}
                  data-page={page}
                  role="img"
                  aria-label={`Página ${page + 1}`}
                  style={{ left, top }}
                >
                  {page >= first && page <= last && (
                    <Sheet
                      book={book}
                      page={page}
                      turns={turns}
                      size={{ width, height }}
                      waits={stage === 'grows'}
                      onDrawn={setDrawn}
                      onLost={onLost}
                    />
                  )}
                  {stage === 'landed' && (
                    <Words
                      // Turned, nothing of them is selected.
                      key={turns}
                      book={book}
                      page={page}
                      turns={turns}
                      size={{ width, height }}
                      hits={found.hits.filter((hit) => hit.page === page)}
                      current={found.current}
                    />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div ref={footRef} className="pages-foot">
        {lost && (
          <span className="trouble" role="status">
            Parte deste PDF não aparece aqui.{' '}
            {takeOut ? goesWhole : 'Baixe para ver tudo.'}
          </span>
        )}
        {uncopied && (
          <span className="trouble" role="status">
            Não deu para copiar. Selecione menos páginas.
          </span>
        )}
        {finds && (
          <Find
            view={found}
            input={inputRef}
            onWrite={write}
            onGo={(by) => search.go(by)}
          />
        )}
        <div
          className="bar"
          role="group"
          aria-label="Páginas e zoom"
          onClick={giveBack}
        >
          <IconButton
            name="Miniaturas"
            icon="side"
            aria-pressed={aside}
            onClick={() => {
              // The pages make room.
              if (drawnRef.current)
                glide.hold(areaRef.current!, drawnRef.current);
              choose(!aside);
            }}
          />
          <span className="pages-count">
            {current + 1} de {book.count}
          </span>
          <IconButton
            name="Diminuir"
            icon="minus"
            onClick={() => zoomBy(1 / 1.25)}
          />
          <button
            type="button"
            className="percent only-icon"
            title={next === 'width' ? 'Ajustar à largura' : 'Ajustar à página'}
            // A whole page is the one being read, not the end of one and the start of another.
            onClick={() =>
              zoomTo(next, undefined, next === 'page' ? current : undefined)
            }
          >
            {Math.round(scale * 100)}%
          </button>
          <IconButton
            name="Aumentar"
            icon="plus"
            onClick={() => zoomBy(1.25)}
          />
          <IconButton
            name="Girar"
            icon="rotate"
            onClick={() => {
              setTurns((turns + 1) % 4);
              showTurned(areaRef.current!);
            }}
          />
          <IconButton
            name="Buscar no documento"
            icon="search"
            aria-pressed={finds}
            onClick={(event) => {
              // Or the keyboard goes back to the pages.
              event.stopPropagation();
              if (finds) endFind();
              else find();
            }}
          />
        </div>
      </div>
    </>
  );
}

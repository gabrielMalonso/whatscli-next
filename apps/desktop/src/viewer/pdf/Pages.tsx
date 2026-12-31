import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { IconButton } from '../../list/IconButton.tsx';
import { hearZoom } from '../enlarge.ts';
import { Book } from './book.ts';
import type { Trouble } from './book.ts';
import { Layout, scaleOf } from './layout.ts';
import type { Fit, Room, Size } from './layout.ts';
import { Leaves } from './Leaves.tsx';
import { Sheet } from './Sheet.tsx';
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
  onTrouble,
}: {
  blob: Blob;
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
    <Reader {...open} lost={lost} onLost={lose} />
  ) : (
    <span className="loading" role="status" aria-label="Carregando" />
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
  lost,
  onLost,
}: {
  book: Book;
  sizes: readonly Size[];
  lost: boolean;
  onLost: () => void;
}) {
  const areaRef = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<(Room & { top: number }) | null>(null);
  const [fit, setFit] = useState<Fit>('start');
  const [turns, setTurns] = useState(0);
  const [aside, setAside] = useState(false);
  /** The first and the last page near the screen, and the one being read. */
  const [near, setNear] = useState('0 0 0');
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

  const look = () => {
    const { clientHeight: view } = areaRef.current!;
    const { top } = atRef.current;
    if (layout)
      setNear(
        [
          layout.at(top - view / 2),
          layout.at(top + view * 1.5),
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
  /** Around the pointer, or the middle, or with a page at the top. */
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
    setFit(next);
  };
  const zoomBy = (factor: number, at?: MouseEvent) =>
    zoomTo(factor === 0 ? 'start' : wantedRef.current * factor, at);
  const goTo = (page: number) => {
    if (layout) moveTo(atRef.current.left, layout.boxOf(page).top);
    look();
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
      setRoom({
        width: area.clientWidth - 2 * parseFloat(paddingLeft),
        height: area.clientHeight - top - parseFloat(paddingBottom),
        gap: parseFloat(rowGap),
        top,
      }),
    );
    observer.observe(area);
    return () => observer.disconnect();
  }, []);

  const settle = useEffectEvent((layout: Layout) => {
    const before = drawnRef.current;
    drawnRef.current = layout;
    wantedRef.current = scale;
    if (before) {
      const { place, x, y } =
        heldRef.current ??
        holdAt(before, areaRef.current!.clientWidth / 2, room?.top ?? 0);
      heldRef.current = null;
      const point = layout.pointOf(place);
      moveTo(point.x - x, point.y - y + (room?.top ?? 0));
    }
    look();
  });
  useLayoutEffect(() => {
    if (layout) settle(layout);
  }, [layout]);

  const zoom = useEffectEvent(zoomBy);
  const zoomAt = useEffectEvent(zoomTo);
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const area = areaRef.current!;
    const { target, key } = event;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (!(target instanceof Element)) return;
    if (target !== document.body && !area.closest('dialog')!.contains(target))
      return;
    // A button does what it says.
    if (key === ' ' && target.closest('button')) return;
    const view = area.clientHeight;
    const by = {
      ArrowUp: -40,
      ArrowDown: 40,
      PageUp: -0.9 * view,
      PageDown: 0.9 * view,
      ' ': (event.shiftKey ? -0.9 : 0.9) * view,
      Home: -area.scrollHeight,
      End: area.scrollHeight,
    }[key];
    if (by === undefined) return;
    // By itself the area moves in steps, and a key that comes during them is lost.
    event.preventDefault();
    area.scrollBy(0, by);
  });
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
    window.addEventListener('keydown', (event) => onKeyDown(event), { signal });
    // Not from what the person went to meanwhile.
    if (document.activeElement?.matches('body, .viewer .shuts'))
      area.focus({ preventScroll: true });
    return () => listening.abort();
  }, []);

  /** After a click, the keys are of the pages again. Who came by the keyboard stays. */
  const giveBack = ({ detail }: { detail: number }) => {
    if (detail) areaRef.current!.focus({ preventScroll: true });
  };
  return (
    <>
      {aside && (
        <Leaves
          book={book}
          sizes={sizes}
          turns={turns}
          current={current}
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
          <div style={{ width: layout.width, height: layout.height }}>
            {Array.from({ length: last - first + 1 }, (_, index) => {
              const page = first + index;
              const { left, top, width, height } = layout.boxOf(page);
              return (
                <div
                  key={`${page} ${turns}`}
                  role="img"
                  aria-label={`Página ${page + 1}`}
                  style={{ left, top }}
                >
                  <Sheet
                    book={book}
                    page={page}
                    turns={turns}
                    size={{ width, height }}
                    onLost={onLost}
                  />
                </div>
              );
            })}
          </div>
        )}
      </div>
      <div className="pages-foot">
        {lost && (
          <span className="trouble" role="status">
            Parte deste PDF não aparece aqui. Baixe para ver tudo.
          </span>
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
            onClick={() => setAside(!aside)}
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
            onClick={() => setTurns((turns + 1) % 4)}
          />
        </div>
      </div>
    </>
  );
}

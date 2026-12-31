import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Book } from './book.ts';
import { Layout, inside } from './layout.ts';
import type { Size } from './layout.ts';
import { Sheet } from './Sheet.tsx';

/** The small pages beside the document. Only those near the screen are drawn. */
export function Leaves({
  book,
  sizes,
  turns,
  current,
  onGo,
  onLost,
}: {
  book: Book;
  sizes: readonly Size[];
  turns: number;
  current: number;
  onGo: (page: number) => void;
  onLost: () => void;
}) {
  const column = useRef<HTMLDivElement>(null);
  /** From the theme: how large a page can be, its number and the space between two. */
  const [box, setBox] = useState<
    (Size & Record<'label' | 'gap', number>) | null
  >(null);
  const [near, setNear] = useState('0 0');
  const small = useMemo(
    () => box && sizes.map((size) => inside(size, box)),
    [sizes, box],
  );
  const layout = useMemo(
    () =>
      box &&
      small &&
      new Layout(
        small.map(({ height }) => ({
          width: box.width,
          height: height + box.label,
        })),
        { width: box.width, height: 0, gap: box.gap },
      ),
    [small, box],
  );
  useLayoutEffect(() => {
    const style = getComputedStyle(column.current!);
    const px = (name: string) => parseFloat(style.getPropertyValue(name));
    setBox({
      width: px('--leaf-width'),
      height: px('--leaf-height'),
      label: px('--label'),
      gap: px('--space'),
    });
  }, []);
  const look = () => {
    const { scrollTop, clientHeight } = column.current!;
    if (layout)
      setNear(
        `${layout.at(scrollTop - clientHeight / 2)} ${layout.at(scrollTop + clientHeight * 1.5)}`,
      );
  };
  // The one being read stays in sight, in the middle when it was not.
  useLayoutEffect(() => {
    if (!layout) return;
    const list = column.current!;
    const { top, height } = layout.boxOf(current);
    if (
      top < list.scrollTop ||
      top + height > list.scrollTop + list.clientHeight
    )
      list.scrollTop = top - (list.clientHeight - height) / 2;
  }, [layout, current]);
  useEffect(look, [layout]);
  const [first, last] = near.split(' ').map(Number) as [number, number];
  return (
    <div
      ref={column}
      className="leaves"
      role="group"
      aria-label="Miniaturas"
      onScroll={look}
    >
      {layout && small && (
        <div style={{ width: layout.width, height: layout.height }}>
          {Array.from({ length: last - first + 1 }, (_, index) => {
            const page = first + index;
            const { top } = layout.boxOf(page);
            return (
              <button
                key={`${page} ${turns}`}
                type="button"
                aria-label={`Página ${page + 1}`}
                aria-current={page === current}
                style={{ top }}
                onClick={() => onGo(page)}
              >
                <Sheet
                  book={book}
                  page={page}
                  turns={turns}
                  size={small[page]!}
                  onLost={onLost}
                />
                {page + 1}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

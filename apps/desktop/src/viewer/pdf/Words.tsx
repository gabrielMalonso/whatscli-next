import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Book, Lettering } from './book.ts';
import type { Size } from './layout.ts';
import type { Hit } from './search.ts';
import { letSelect } from './selection.ts';

/** A page that only passes needs no words: in ms. */
const passingMs = 80;

/** What the style sheet paints, by name: every hit, and over it the one that the person is at. */
const painted = (name: 'pdf-found' | 'pdf-current'): Highlight => {
  const known = CSS.highlights.get(name);
  if (known) return known;
  const made = new Highlight();
  made.priority = name === 'pdf-current' ? 1 : 0;
  CSS.highlights.set(name, made);
  return made;
};

function rangeOf({ spans, words }: Lettering, { from, to }: Hit): Range | null {
  const start = words.pieceAt(from);
  const end = words.pieceAt(to - 1);
  const first = spans[start.piece]?.firstChild;
  const last = spans[end.piece]?.firstChild;
  if (!first || !last) return null;
  const range = document.createRange();
  range.setStart(first, start.offset);
  range.setEnd(last, end.offset + 1);
  return range;
}

/**
 * The words of a page over it, which are not drawn, but can be selected and marked. They are laid
 * out once, in points of the paper, and then only get larger or smaller with it, so what is
 * selected stays.
 */
export function Words({
  book,
  page,
  turns,
  size: { width },
  hits,
  current,
}: {
  book: Book;
  page: number;
  turns: number;
  size: Size;
  /** Only those of this page. */
  hits: readonly Hit[];
  current: Hit | null;
}) {
  const place = useRef<HTMLDivElement>(null);
  const [lettering, setLettering] = useState<Lettering | null>(null);
  useEffect(() => {
    let here = true;
    const letter = async () => {
      const made = await book.letter(page);
      if (here) setLettering(made);
    };
    const timer = setTimeout(
      // Then it only cannot be selected: what is drawn says when a part of it is missing.
      () => void letter().catch(() => {}),
      passingMs,
    );
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [book, page]);
  // With the size that it is drawn in, and not before.
  useLayoutEffect(() => {
    if (!lettering) return;
    place.current!.replaceChildren(lettering.element);
    return letSelect(page, lettering);
  }, [lettering, page]);
  useEffect(() => {
    if (!lettering) return;
    const marked = hits.flatMap((hit) => {
      const range = rangeOf(lettering, hit);
      const name = hit === current ? 'pdf-current' : 'pdf-found';
      return range ? [{ range, highlight: painted(name) }] : [];
    });
    for (const { range, highlight } of marked) highlight.add(range);
    return () => {
      for (const { range, highlight } of marked) highlight.delete(range);
    };
  }, [lettering, hits, current]);
  const quarters = ((lettering?.turns ?? 0) + turns) % 4;
  const paper = lettering?.paper ?? { width: 1, height: 1 };
  const scale = width / (quarters % 2 ? paper.height : paper.width);
  // Turned around its corner, it comes back over the page.
  const back = ['0, 0', '0, -100%', '-100%, -100%', '-100%, 0'][quarters];
  const transform = `scale(${scale}) rotate(${quarters * 90}deg) translate(${back})`;
  return (
    <div className="lettering">
      <div ref={place} style={{ ...paper, transform }} />
    </div>
  );
}

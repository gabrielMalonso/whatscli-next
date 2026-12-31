import { mac } from '../../conversation/typing.ts';
import { safeText } from '../../list/text.ts';
import type { Book, Lettering } from './book.ts';

type Letters = Lettering & {
  page: number;
  /** Fills the page below its words. */
  ground: HTMLElement;
};
/** The words that are over the pages now, in no order. */
const lettered = new Map<Element, Letters>();

/** Until the returned function runs, the words of a page can be selected and copied. */
export function letSelect(page: number, lettering: Lettering): () => void {
  const { element } = lettering;
  const ground = document.createElement('div');
  ground.className = 'ground';
  element.append(ground);
  lettered.set(element, { ...lettering, page, ground });
  return () => lettered.delete(element);
}

const lettersOf = (node: Node | null): Letters | undefined => {
  const element = node instanceof Element ? node : node?.parentElement;
  return lettered.get(element?.closest('.words') as Element);
};

/** What is selected in the page, or null when it is nothing of these. */
function selected(): { selection: Selection; range: Range } | null {
  const selection = document.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  return { selection, range: selection.getRangeAt(0) };
}

/** Whether some words of the pages are selected. */
export const isSelecting = (): boolean =>
  lettersOf(selected()?.selection.anchorNode ?? null) !== undefined;

/** What a selection has of one page. */
function cut({ spans, words }: Letters, range: Range): string {
  let from = -1;
  let to = 0;
  for (const [index, { firstChild: node }] of spans.entries()) {
    if (!node || !range.intersectsNode(node)) continue;
    const { startContainer, startOffset, endContainer, endOffset } = range;
    const first = node === startContainer ? startOffset : 0;
    const last =
      node === endContainer ? endOffset : (node.textContent?.length ?? 0);
    if (first >= last) continue;
    const start = words.starts[index]!;
    if (from < 0) from = start + first;
    to = start + last;
  }
  return from < 0 ? '' : words.text.slice(from, to);
}

/**
 * Puts what fills a page beside the piece nearest to the pointer, in the order of the words. Without
 * it, WebKit would take a selection to the end of the page wherever there are no words.
 */
function land(event: PointerEvent): void {
  const { target, offsetX: x, offsetY: y } = event;
  const letters = lettered.get((target as Element).parentElement!);
  if (!letters || target !== letters.ground) return;
  let nearest: HTMLElement | null = null;
  let isBefore = false;
  let least = Infinity;
  for (const span of letters.spans) {
    if (!span.isConnected) continue;
    // In points of the paper, whatever the size of the page and however it is turned.
    const { offsetLeft: left, offsetTop: top, offsetHeight: height } = span;
    const wide = Number(span.style.getPropertyValue('--scale-x') || 1);
    const right = left + span.offsetWidth * wide;
    const across = Math.max(left - x, 0, x - right);
    const down = Math.max(top - y, 0, y - top - height);
    // The line counts first, and then the place in it.
    const far = across + 20 * down;
    if (far >= least) continue;
    least = far;
    nearest = span;
    isBefore = y < top || (y <= top + height && x < left);
  }
  if (!nearest) return;
  if (isBefore) nearest.before(letters.ground);
  else nearest.after(letters.ground);
  if (!(event.buttons & 1)) return;
  const [node, offset] = [nearest.firstChild!, isBefore ? 0 : Infinity];
  // WebKit looked at what is there before this moved, and says nothing of it until the next event.
  setTimeout(() => {
    const selection = document.getSelection()!;
    if (node.isConnected && lettersOf(selection.anchorNode))
      selection.extend(node, Math.min(offset, node.textContent!.length));
  });
}

/** The words of the pages are selected as those of any text, and copied, until `signal`. */
export function hearSelection(
  area: HTMLElement,
  book: Book,
  {
    onEnds,
    onLost,
    current,
  }: {
    /** The pages where the selection begins and ends: they must stay. */
    onEnds: (pages: readonly number[]) => void;
    /** What was selected could not be copied. */
    onLost: () => void;
    /** The page being read. */
    current: () => number;
  },
  signal: AbortSignal,
): void {
  // Also before the button goes down, so that it goes down in the right place.
  area.addEventListener('pointermove', land, { signal });
  document.addEventListener(
    'selectionchange',
    () => {
      const now = selected();
      const { anchorNode = null, focusNode = null } = now?.selection ?? {};
      const pages = [anchorNode, focusNode].flatMap(
        (node) => lettersOf(node)?.page ?? [],
      );
      onEnds(pages);
    },
    { signal },
  );

  const onCopy = (event: ClipboardEvent) => {
    const { target, clipboardData } = event;
    const range = selected()?.range;
    if (!range || (target as Element).matches?.('input, textarea')) return;
    const here = new Map(
      [...lettered.values()]
        .filter(({ element }) => range.intersectsNode(element))
        .map((letters) => [letters.page, cut(letters, range)]),
    );
    if (!here.size) return;
    event.preventDefault();
    const first = Math.min(...here.keys());
    const pages = Array.from(
      { length: Math.max(...here.keys()) - first + 1 },
      (_, index) => first + index,
    );
    const join = (texts: readonly string[]) =>
      safeText(texts.map((text) => text.trimEnd()).join('\n'));
    if (here.size === pages.length)
      return clipboardData?.setData(
        'text/plain',
        join(pages.map((page) => here.get(page)!)),
      );
    // Pages between the two ends are not here, and WebKit takes what comes later only so.
    const all = async () => {
      const texts: string[] = [];
      for (const page of pages)
        texts.push(here.get(page) ?? (await book.wordsOf(page)).text);
      return new Blob([join(texts)], { type: 'text/plain' });
    };
    navigator.clipboard
      .write([new ClipboardItem({ 'text/plain': all() })])
      .catch(onLost);
  };
  document.addEventListener('copy', onCopy, { signal });

  const onKeyDown = (event: KeyboardEvent) => {
    const { key, ctrlKey, metaKey, altKey, shiftKey, target } = event;
    if (key.toLowerCase() !== 'a' || altKey || shiftKey) return;
    if (mac ? !metaKey || ctrlKey : !ctrlKey || metaKey) return;
    if ((target as Element).matches('input')) return;
    // Only the pages near the screen are here, so all of them would be a part that looks whole.
    event.preventDefault();
    const page = current();
    for (const letters of lettered.values())
      if (letters.page === page)
        document.getSelection()!.selectAllChildren(letters.element);
  };
  window.addEventListener('keydown', onKeyDown, { signal });
}

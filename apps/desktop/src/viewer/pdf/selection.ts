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
 * The words of the pages are selected as those of any text, until `signal`. Each piece has a place
 * of its own, and WebKit, with the pointer between two, would take the selection to the end of the
 * page. So while the mouse is down what fills the page is right after the last piece that was
 * selected, as in the viewer of PDF.js.
 */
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
  let isDown = false;
  const onDown = (event: PointerEvent) => {
    if (event.button !== 0 || !area.contains(event.target as Node)) return;
    isDown = true;
    area.toggleAttribute('data-selecting', true);
  };
  const onUp = () => {
    if (!isDown) return;
    isDown = false;
    area.toggleAttribute('data-selecting', false);
    for (const { element, ground } of lettered.values()) element.append(ground);
  };
  document.addEventListener('pointerdown', onDown, { signal });
  document.addEventListener('pointerup', onUp, { signal });
  window.addEventListener('blur', onUp, { signal });

  const follow = ({
    anchorNode,
    anchorOffset,
    focusNode,
    focusOffset,
  }: Selection) => {
    const letters = lettersOf(focusNode);
    const span = focusNode?.parentElement;
    if (
      !letters ||
      !span ||
      !anchorNode ||
      span.parentElement !== letters.element
    )
      return;
    const order = anchorNode.compareDocumentPosition(focusNode);
    const isBack =
      order === 0
        ? focusOffset < anchorOffset
        : (order & Node.DOCUMENT_POSITION_PRECEDING) !== 0;
    // At the start of a piece, it is the one before that is selected.
    if (isBack || focusOffset === 0) span.before(letters.ground);
    else span.after(letters.ground);
  };
  document.addEventListener(
    'selectionchange',
    () => {
      const now = selected();
      const { anchorNode = null, focusNode = null } = now?.selection ?? {};
      const pages = [anchorNode, focusNode].flatMap(
        (node) => lettersOf(node)?.page ?? [],
      );
      onEnds(pages);
      if (isDown && now) follow(now.selection);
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

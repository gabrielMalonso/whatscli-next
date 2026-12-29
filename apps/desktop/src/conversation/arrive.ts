/** How far what was there comes from, in px. More would leave the top empty for a moment. */
const farthest = 96;

/**
 * Rows came after `last`, at the end of the conversation, which already shows them. They grow a
 * little, and what is above goes up from where it was: `from` is where `last` was in the window,
 * also on its way, or null when the person was elsewhere. The whole area moves, never the rows
 * from it: see Scroller.tsx.
 */
export function arrive(
  area: HTMLElement,
  last: HTMLElement,
  from: number | null,
): void {
  // Before it is drawn, but once the text box has the size that it stays with.
  queueMicrotask(() => {
    if (!last.isConnected) return;
    const { style, dataset } = area;
    style.animation = 'none';
    const by = from === null ? 0 : from - last.getBoundingClientRect().top;
    // So many that nothing of what was there is left to follow.
    if (Math.abs(by) > area.clientHeight) return;
    for (let row = last.nextElementSibling; row; row = row.nextElementSibling)
      grow(row as HTMLElement);
    const near = Math.max(-farthest, Math.min(by, farthest));
    style.setProperty('--by', `${near}px`);
    dataset.rises = '';
    // From its start, also when the one before had not ended.
    style.animation = '';
  });
}

/** Only once: what else moves in the row, such as its highlight, would start this again. */
function grow(row: HTMLElement): void {
  row.dataset.arrives = '';
  // Not what turns without an end, such as a file on its way.
  const moves = row
    .getAnimations({ subtree: true })
    .filter(
      (move) => (move as CSSAnimation).animationName === 'conversation-arrives',
    );
  void Promise.allSettled(moves.map(({ finished }) => finished)).then(() => {
    delete row.dataset.arrives;
  });
}

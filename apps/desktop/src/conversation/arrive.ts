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
    area.style.animation = 'none';
    const by = from === null ? 0 : from - last.getBoundingClientRect().top;
    // So many that nothing of what was there is left to follow.
    if (Math.abs(by) > area.clientHeight) return;
    for (let row = last.nextElementSibling; row; row = row.nextElementSibling)
      grow(row as HTMLElement);
    rise(area, by);
  });
}

/**
 * The person went to a message of the open conversation, which is there at once: only the last
 * steps are drawn. `by` is how far it came, and which way.
 */
export function glide(area: HTMLElement, by: number): void {
  area.style.animation = 'none';
  // Read, or the one before would go on.
  void area.offsetHeight;
  rise(area, by);
}

const bottomOf = (area: Element): number =>
  area.querySelector('.entries')!.getBoundingClientRect().bottom;

/** Where the last message is on screen, also on its way. Null for who reads further up. */
export const endOf = (area: Element): number | null =>
  area.parentElement!.querySelector('.to-end') ? null : bottomOf(area);

/**
 * The text box got another height at once, and the end of the conversation goes there from `from`.
 * In a chat with room left under its messages, they stay.
 */
export function follow(area: HTMLElement, from: number): void {
  area.style.animation = 'none';
  // As Scroller.tsx does, but only once it hears of the new size.
  area.scrollTop = area.scrollHeight;
  glide(area, from - bottomOf(area));
}

function rise({ style, dataset }: HTMLElement, by: number): void {
  const near = Math.max(-farthest, Math.min(by, farthest));
  style.setProperty('--by', `${near}px`);
  dataset.rises = '';
  // From its start, also when the one before had not ended.
  style.animation = '';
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

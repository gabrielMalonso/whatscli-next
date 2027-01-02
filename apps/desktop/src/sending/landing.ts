import { wereSent } from '../conversation/outgoing.ts';
import { keep } from '../stickers/leaving.ts';

/** The rows that went as the runtime listed their files, until the new one is there. */
const gone = new Map<string, HTMLElement>();

/** Of a file on its way. Call what it returns as its row goes. */
export function leaveRow(key: string): () => void {
  const row = document.querySelector<HTMLElement>(`[data-key="${key}"]`);
  return () => {
    if (!row) return;
    const line = row.querySelector<HTMLElement>('.going');
    // It can be fading already.
    if (line) line.style.opacity = getComputedStyle(line).opacity;
    gone.set(key, row);
    // The new row comes with the same change, or there is none.
    queueMicrotask(() => gone.delete(key));
  };
}

/**
 * Every row, as it comes. That of a file sent from here takes the place of another, and goes on
 * from it: the line fades there, and the photo stays until its own is drawn.
 */
export function goOn(row: HTMLElement | null): void {
  const key = wereSent.get(row?.dataset.key ?? '');
  const before = key && gone.get(key);
  if (!before) return;
  wereSent.delete(row!.dataset.key!);
  const photo = row!.querySelector('.photo');
  const line = before.querySelector('.going')?.cloneNode(true) as
    HTMLElement | undefined;
  if (line) {
    line.classList.add('leaving');
    line.ariaHidden = 'true';
    line.addEventListener('animationend', () => line.remove());
    (photo ?? row!.querySelector('.bubble'))?.append(line);
  }
  // After the line: the next change in there says whether its own comes.
  const picture = before.querySelector('.photo > img');
  if (photo && picture && !photo.matches('.video')) keep(photo, [picture]);
}

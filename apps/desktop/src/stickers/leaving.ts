/** Where a sticker was in the panel, in the window. */
export type From = Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>;

/**
 * The sticker that was just sent goes from the panel to its message, which is there from the first
 * frame. Only its picture moves, and the end of the conversation, which goes up, takes it along.
 */
export function fly(key: string, from: From): void {
  // Once the message is drawn, and before it is seen.
  requestAnimationFrame(() => {
    const picture = document.querySelector<HTMLImageElement>(
      `.entry[data-key="${CSS.escape(key)}"] .sticker img`,
    );
    if (!picture) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    stay(picture, still ? null : move(picture, from));
  });
}

function move(picture: HTMLElement, from: From): Animation {
  const { left, top, width } = picture.getBoundingClientRect();
  const style = getComputedStyle(picture);
  const x = from.left - left;
  const y = from.top - top;
  // The build writes 260ms as .26s.
  const time = style.getPropertyValue('--time-photo');
  return picture.animate(
    [
      {
        transformOrigin: '0 0',
        transform: `translate(${x}px, ${y}px) scale(${from.width / width})`,
      },
      { transformOrigin: '0 0', transform: 'none' },
    ],
    {
      duration: parseFloat(time) * (time.endsWith('ms') ? 1 : 1000),
      easing: style.getPropertyValue('--ease').trim(),
    },
  );
}

/**
 * Once the runtime lists the message, another row takes its place, and has no picture for some
 * frames. This one stays there until then, also on its way.
 */
function stay(picture: HTMLImageElement, moving: Animation | null): void {
  const entries = picture.closest('.entries')!;
  // With its speaker, when it has a sound.
  const all = [...picture.parentElement!.children];
  const rows = new MutationObserver(() => {
    if (picture.isConnected) return;
    rows.disconnect();
    // Empty, or it is of another one, and this one was given up.
    const box = entries.querySelector(
      '.own:last-child > .sticker-in > .sticker:empty',
    );
    if (box) keep(box, all, moving);
  });
  rows.observe(entries, { childList: true });
}

/** Keeps what was sent in the box of its message, until that has a picture of its own. */
export function keep(
  box: Element,
  all: readonly Element[],
  moving: Animation | null = null,
): void {
  // stickers.css shows nothing else there meanwhile.
  for (const part of all) part.classList.add('just-sent');
  box.append(...all);
  const leave = () => all.forEach((part) => part.remove());
  const parts = new MutationObserver(() => {
    const own = box.querySelector<HTMLImageElement>(
      'img:not(.just-sent, .thumbnail)',
    );
    if (!own && box.querySelector('.loading')) return;
    parts.disconnect();
    // It failed, and says so.
    if (!own) return leave();
    const change = () => {
      // Its address changes when its sound plays, and that is not for this.
      own.onload = own.onerror = null;
      leave();
      const effect = moving?.effect as KeyframeEffect | undefined;
      if (effect) effect.target = own;
    };
    // WebKit refuses to decode one that did not load yet.
    own.onload = () => void own.decode().then(change, change);
    own.onerror = change;
  });
  parts.observe(box, { childList: true });
}

/**
 * The panel goes with the first click, so the second one of a double click would open a photo, or
 * answer a message, that was under it. It is for nothing.
 */
export function dropSecondClick(): void {
  const names = ['mousedown', 'mouseup', 'click', 'dblclick'] as const;
  const hear = (event: MouseEvent) => {
    if (event.detail > 1) {
      event.preventDefault();
      event.stopPropagation();
    } else if (event.type === 'mousedown')
      for (const name of names)
        window.removeEventListener(name, hear, { capture: true });
  };
  for (const name of names)
    window.addEventListener(name, hear, { capture: true });
}

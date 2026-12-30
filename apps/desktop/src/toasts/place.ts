/** From which edge of the window they come, and how much of it they leave clear. */
type Place = { edge: 'top' | 'bottom'; clear: number };

/**
 * Over the end of the list, above the chats that are away and what is below them. Where only the conversation is on
 * screen, at its top: at its end they would cover the text box, or the last message. A panel that
 * takes its place has its own box there, and nothing at the foot.
 */
function placeNow(): Place {
  const chats = document.querySelector('.place:not([inert]) > .chats');
  const list = chats?.querySelector('.list');
  const header = chats?.querySelector('.conversation > header');
  const sees = (part: Element) =>
    part.checkVisibility({ visibilityProperty: true });
  if (list && header && !sees(list) && sees(header)) {
    // With what the conversation says below it: that it is late, and the pinned message.
    const tops = chats!.querySelectorAll(
      '.conversation > :is(header, .strip, .pinned), .now-playing',
    );
    const { bottom } = [...tops].at(-1)!.getBoundingClientRect();
    return { edge: 'top', clear: bottom };
  }
  const clear = [
    list?.querySelector<HTMLElement>('.away'),
    // The audio that plays elsewhere is below them, also where there is no list.
    document.querySelector<HTMLElement>('.now-playing'),
    document.querySelector<HTMLElement>('.tools:not([inert])'),
  ].reduce((sum, part) => sum + (part?.offsetHeight ?? 0), 0);
  return { edge: 'bottom', clear };
}

/** The same, but beyond an open menu that would be under them: the person is about to use it. */
function besideMenu(place: Place, box: HTMLElement): Place {
  const menu = document.querySelector<HTMLElement>('.menu');
  const height = box.querySelector<HTMLElement>('.toast')?.offsetHeight ?? 0;
  if (!menu || !height) return place;
  const { left, right } = box.getBoundingClientRect();
  // Its own place and size, because it is drawn smaller while it grows.
  const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = menu;
  if (offsetLeft >= right || offsetLeft + offsetWidth <= left) return place;
  const end = offsetTop + offsetHeight;
  // From the edge that they stand at.
  const [near, far] =
    place.edge === 'top'
      ? [offsetTop, end]
      : [innerHeight - end, innerHeight - offsetTop];
  const isOver = near < place.clear + 2 * height && far > place.clear;
  const fits = far + 2 * height < innerHeight;
  return isOver && fits ? { ...place, clear: far } : place;
}

/**
 * Keeps the box of the toasts over everything, in its place, until the returned function runs.
 * What is outside an open window takes no click, so the box goes into the last one that opened.
 */
export function keepInPlace(box: HTMLElement): () => void {
  const settle = () => {
    const windows = document.querySelectorAll('dialog:modal');
    const over = [...windows].at(-1) ?? document.body;
    if (box.parentNode !== over) over.append(box);
    if (!box.matches(':popover-open')) box.showPopover();
    const { edge, clear } = besideMenu(placeNow(), box);
    box.dataset.edge = edge;
    box.style.setProperty('--clear', `${clear}px`);
  };
  settle();
  const changes = new MutationObserver(settle);
  changes.observe(document.body, {
    subtree: true,
    childList: true,
    attributeFilter: ['open', 'class', 'inert'],
  });
  window.addEventListener('resize', settle);
  return () => {
    changes.disconnect();
    window.removeEventListener('resize', settle);
  };
}

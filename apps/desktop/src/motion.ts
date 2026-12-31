/** Gives a picture of `element`, which is drawn apart, the color of the account it was in. */
function keepColor(picture: HTMLElement, element: HTMLElement): void {
  const tint = element.closest<HTMLElement>('.tint');
  if (!tint) return;
  picture.classList.add('tint');
  picture.style.setProperty('--main', tint.style.getPropertyValue('--main'));
}

/** What `element` looks like now, without its name, focus or click. */
function pictureOf(element: HTMLElement, className: string): HTMLElement {
  const picture = document.createElement('div');
  picture.className = `${className} leaving`;
  picture.style.cssText = element.style.cssText;
  picture.ariaHidden = 'true';
  picture.inert = true;
  picture.append(...element.cloneNode(true).childNodes);
  // A copy of a list of choices has the first one.
  const chosen = element.querySelectorAll('select');
  picture.querySelectorAll('select').forEach((select, index) => {
    select.selectedIndex = chosen[index]!.selectedIndex;
  });
  // It goes on from where a movement was.
  const { opacity, transform } = getComputedStyle(element);
  Object.assign(picture.style, { opacity, transform });
  keepColor(picture, element);
  return picture;
}

function show(
  picture: HTMLElement,
  scrolled: readonly number[],
  parent: Element = document.body,
): void {
  parent.append(picture);
  [...picture.querySelectorAll('*')].forEach((part, index) => {
    if (scrolled[index]) part.scrollTop = scrolled[index];
  });
  const fades = picture.getAnimations().map(({ finished }) => finished);
  void Promise.allSettled(fades).then(() => picture.remove());
}

const scrolledIn = (element: HTMLElement): number[] =>
  [...element.querySelectorAll('*')].map(({ scrollTop }) => scrollTop);

/** Where it is drawn, for a picture whose place came from what was around it. */
function hold(picture: HTMLElement, element: HTMLElement): void {
  const { left, top } = element.getBoundingClientRect();
  Object.assign(picture.style, {
    transform: 'none',
    left: `${left}px`,
    top: `${top}px`,
    width: `${element.offsetWidth}px`,
    height: `${element.offsetHeight}px`,
  });
}

/**
 * Leaves a picture of `element` to fade in its place, when it goes from the document. The element
 * itself goes at once: nothing waits for the picture, which has no name, focus or click. Call it
 * from the cleanup of a layout effect, or before an update. The style of `className` with
 * `leaving` says how it fades. `ready` runs once the page is as it will be, and says whether the
 * picture is wanted. `parent` is for one that takes its style from what is around it.
 */
export function leave(
  element: HTMLElement,
  className: string,
  ready?: (picture: HTMLElement) => boolean,
  parent?: Element,
): void {
  const picture = pictureOf(element, className);
  if (ready) hold(picture, element);
  const scrolled = scrolledIn(element);
  queueMicrotask(() => {
    // Only the effect ran again, as StrictMode does.
    if (element.isConnected) return;
    if (ready?.(picture) ?? true) show(picture, scrolled, parent);
  });
}

/** The same for a dialog, just before it closes: after that it is not drawn. */
export function leaveOpen(dialog: HTMLDialogElement): void {
  const picture = pictureOf(dialog, dialog.className);
  hold(picture, dialog);
  // One of the conversation has its messages in it, which look so only there.
  show(
    picture,
    scrolledIn(dialog),
    dialog.closest('.conversation') ?? undefined,
  );
}

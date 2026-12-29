/** Gives a picture of `element`, which is drawn apart, the color of the account it was in. */
function keepColor(picture: HTMLElement, element: HTMLElement): void {
  const tint = element.closest<HTMLElement>('.tint');
  if (!tint) return;
  picture.classList.add('tint');
  picture.style.setProperty('--main', tint.style.getPropertyValue('--main'));
}

/**
 * Leaves a picture of `element` to fade in its place, when it goes from the document. The element
 * itself goes at once: nothing waits for the picture, which has no name, focus or click. Call it
 * from the cleanup of a layout effect. The style of `className` with `leaving` says how it fades.
 */
export function leave(element: HTMLElement, className: string): void {
  const { opacity, transform } = getComputedStyle(element);
  const picture = element.cloneNode(true) as HTMLElement;
  picture.className = `${className} leaving`;
  picture.removeAttribute('role');
  picture.removeAttribute('aria-label');
  picture.ariaHidden = 'true';
  picture.inert = true;
  // It goes on from where a movement was.
  Object.assign(picture.style, { opacity, transform });
  keepColor(picture, element);
  const scrolled = [...element.querySelectorAll('*')].map(
    ({ scrollTop }) => scrollTop,
  );
  queueMicrotask(() => {
    // Only the effect ran again, as StrictMode does.
    if (element.isConnected) return;
    document.body.append(picture);
    [...picture.querySelectorAll('*')].forEach((part, index) => {
      if (scrolled[index]) part.scrollTop = scrolled[index];
    });
    const fades = picture.getAnimations().map(({ finished }) => finished);
    void Promise.allSettled(fades).then(() => picture.remove());
  });
}

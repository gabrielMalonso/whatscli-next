/** How long the mouse rests, in ms, before what is around a photo goes. */
const restMs = 2200;

/**
 * Says in `data-rests` that the mouse rests, until the returned function runs. `viewer.css` keeps
 * what is under it. Tab brings all of it back, until the mouse is used again.
 */
export function rest(viewer: HTMLElement): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = '';
  const wake = () => {
    viewer.toggleAttribute('data-rests', false);
    clearTimeout(timer);
    timer = setTimeout(
      () => viewer.toggleAttribute('data-rests', true),
      restMs,
    );
  };
  const onMove = ({ screenX, screenY }: MouseEvent) => {
    // WebKit also says that it moved when what is under it did.
    const place = `${screenX} ${screenY}`;
    if (place !== last) wake();
    last = place;
  };
  const onKeyDown = ({ key }: KeyboardEvent) => {
    if (key !== 'Tab') return;
    viewer.toggleAttribute('data-rests', false);
    clearTimeout(timer);
  };
  const listening = new AbortController();
  const { signal } = listening;
  viewer.addEventListener('mousemove', onMove, { signal });
  viewer.addEventListener('mousedown', wake, { signal });
  viewer.addEventListener('keydown', onKeyDown, { signal });
  wake();
  return () => {
    listening.abort();
    clearTimeout(timer);
    viewer.toggleAttribute('data-rests', false);
  };
}

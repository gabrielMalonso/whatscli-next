/** The keys that scroll what is read, wherever the keyboard is in the viewer, until `signal`. */
export function hearScroll(
  area: HTMLElement,
  signal: AbortSignal,
  onMoved = () => {},
): void {
  const onKeyDown = (event: KeyboardEvent) => {
    const { target, key } = event;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    // With the arrows it selects.
    if (event.shiftKey && key !== ' ') return;
    if (!(target instanceof Element)) return;
    if (target !== document.body && !area.closest('dialog')!.contains(target))
      return;
    // In a box of one line the others are of what is written.
    if (target.matches('input') && !/^(Page|Arrow)(Up|Down)$/.test(key)) return;
    // To the sides the area goes by itself, once it has the keyboard.
    if (key === 'ArrowLeft' || key === 'ArrowRight')
      return area.focus({ preventScroll: true });
    // A button does what it says.
    if (key === ' ' && target.closest('button')) return;
    const view = area.clientHeight;
    const by = {
      ArrowUp: -40,
      ArrowDown: 40,
      PageUp: -0.9 * view,
      PageDown: 0.9 * view,
      ' ': (event.shiftKey ? -0.9 : 0.9) * view,
      Home: -area.scrollHeight,
      End: area.scrollHeight,
    }[key];
    if (by === undefined) return;
    // By itself the area moves in steps, and a key that comes during them is lost.
    event.preventDefault();
    area.scrollBy(0, by);
    onMoved();
  };
  window.addEventListener('keydown', onKeyDown, { signal });
}

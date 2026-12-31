/** Whether the person asked the system for less motion. */
export const isCalm = (): boolean =>
  matchMedia('(prefers-reduced-motion: reduce)').matches;

/** A time of the theme, in ms, for the pace that the person chose. */
export function timeOf(element: Element, name: `--time-${string}`): number {
  const said = getComputedStyle(element).getPropertyValue(name);
  // The build can write 200ms as .2s.
  return parseFloat(said) * (said.endsWith('ms') ? 1 : 1000);
}

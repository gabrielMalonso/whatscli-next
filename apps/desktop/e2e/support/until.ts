/** Asks again until there is an answer. The only way to wait here: never for a fixed time. */
export async function until<T>(
  what: string,
  ask: () => T | Promise<T>,
  limitMs = 10_000,
  /** The errors to try again after. Any other one ends the wait. */
  passing = /stale element|no such (element|frame)/,
): Promise<NonNullable<Exclude<T, false>>> {
  const end = performance.now() + limitMs;
  /** The last error says more than no answer after it. */
  let last: unknown;
  for (;;) {
    try {
      const answer = await ask();
      if (answer !== false && answer != null)
        return answer as NonNullable<Exclude<T, false>>;
    } catch (error) {
      if (!passing.test(String(error))) throw error;
      last = error;
    }
    if (performance.now() > end)
      throw new Error(`Waited ${limitMs / 1000}s in vain: ${what}`, {
        cause: last,
      });
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

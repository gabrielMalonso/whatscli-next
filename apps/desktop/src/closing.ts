/** How long the window says that it did not close. */
const shownMs = 6000;

/** The window stayed open because an action is on its way. */
export class Closing {
  private asked = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly snapshot = (): boolean => this.asked;

  readonly show = (): void => {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.set(false), shownMs);
    this.set(true);
  };

  private set(asked: boolean): void {
    this.asked = asked;
    for (const listener of this.listeners) listener();
  }
}

/** Over everything, also an open photo. */
export const showAbove = (notice: HTMLElement | null): void =>
  notice?.showPopover();

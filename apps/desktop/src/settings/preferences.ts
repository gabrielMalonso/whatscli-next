import type { AccountView } from '../accounts.ts';
import type { Color, PreferenceValues } from '../bridge.ts';

type Keep = (values: PreferenceValues) => Promise<unknown>;

/**
 * What the person chose in the settings. It shows at once, and the Rust side keeps it: what
 * cannot be kept goes back, and the page says so.
 */
export class Preferences {
  private shown: PreferenceValues;
  private kept: PreferenceValues;
  private failed = false;
  private work: Promise<void> = Promise.resolve();
  private readonly keep: Keep;
  private readonly apply: (values: PreferenceValues) => void;
  private readonly listeners = new Set<() => void>();

  /** `apply` runs before anyone hears of a change, so that they can measure what it did. */
  constructor(
    values: PreferenceValues,
    keep: Keep,
    apply: (values: PreferenceValues) => void,
  ) {
    this.shown = this.kept = values;
    this.keep = keep;
    this.apply = apply;
    apply(values);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly snapshot = (): PreferenceValues => this.shown;
  /** Whether the last choice could not be kept. */
  readonly problem = (): boolean => this.failed;

  readonly set = (change: Partial<PreferenceValues>): Promise<void> => {
    const wanted = { ...this.shown, ...change };
    this.show(wanted, false);
    // One at a time, so that the last choice is the one that stays.
    this.work = this.work.then(async () => {
      try {
        await this.keep(wanted);
        this.kept = wanted;
      } catch {
        if (this.shown === wanted) this.show(this.kept, true);
      }
    });
    return this.work;
  };

  private show(values: PreferenceValues, failed: boolean): void {
    this.shown = values;
    this.failed = failed;
    this.apply(values);
    for (const listener of this.listeners) listener();
  }
}

/** An account alone has the color of the app: there is no other to tell it from. */
export const colorOf = (
  { color, colors }: PreferenceValues,
  views: readonly AccountView[],
  { account }: AccountView,
): Color => (views.length > 1 && colors[account]) || color;

/** What of it is only of the look: the style sheets do the rest. */
export function dress({
  theme,
  background,
  pattern,
  compact,
  pace,
}: PreferenceValues): void {
  const { classList, dataset } = document.documentElement;
  classList.toggle('plain', !pattern);
  classList.toggle('compact', compact);
  dataset.theme = theme;
  dataset.background = background;
  dataset.pace = pace;
}

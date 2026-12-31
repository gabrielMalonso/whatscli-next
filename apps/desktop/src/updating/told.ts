import type { UpdateTold } from '../bridge.ts';
import { Listeners } from '../listeners.ts';

/** Whether a newer version of the app waits, or did not go in. The Rust side does all the rest. */
class Told extends Listeners {
  private told: UpdateTold = null;

  readonly snapshot = (): UpdateTold => this.told;

  readonly receive = (told: UpdateTold): void => {
    this.told = told;
    this.tell();
  };
}

export const update = new Told();

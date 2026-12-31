import type { UpdateLooking, UpdateTold } from '../bridge.ts';
import { Listeners } from '../listeners.ts';

/** What the Rust side, which does all of it, says of a newer version of the app. */
export class Told extends Listeners {
  private told: UpdateTold = null;
  private look: UpdateLooking = null;

  /** Whether one waits, or did not go in. */
  readonly snapshot = (): UpdateTold => this.told;
  /** What a look is doing, or what came of it. */
  readonly looking = (): UpdateLooking => this.look;

  readonly receive = (told: UpdateTold, looking: UpdateLooking): void => {
    this.told = told;
    this.look = looking;
    this.tell();
  };

  /** What came of the last look is old news for who comes back. */
  readonly forget = (): void => {
    if (this.look === 'nothing' || this.look === 'unreachable')
      this.receive(this.told, null);
  };
}

export const update = new Told();

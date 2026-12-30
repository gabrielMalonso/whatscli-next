/**
 * The loudest that a raised sound gets: 3 dB under the most that a file plays, because Opus gave
 * back up to 1.2 dB more of invented voices, and 2.6 dB more of a dense tone.
 */
const ceiling = 10 ** (-3 / 20);
/**
 * How fast what was held back goes up again: 5 dB in a second, in blocks of 20 ms. Faster, the
 * noise of the room is heard to rise in each pause; slower, a cough leaves the voice low for long.
 */
const release = 10 ** (0.1 / 20);

const peakOf = (block: Float32Array): number =>
  block.reduce((most, one) => Math.max(most, Math.abs(one)), 0);

/**
 * Makes what is recorded louder, always by as much as the person chose, and holds back only what
 * would go over the ceiling. It gives each block once it knows the next one: so the volume is
 * already down where a loud one begins, along a line and not in a step, which would click.
 */
export class Volume {
  private readonly decibels: () => number;
  private waiting: Float32Array | null = null;
  /** How much of the volume is not held back where the waiting block begins, and the gain there. */
  private free = 1;
  private from = 1;

  /** It is asked at each block, because in the settings it changes meanwhile. */
  constructor(decibels: () => number) {
    this.decibels = decibels;
  }

  /** Takes the next block, or none at the end, and gives the one before it. */
  raise(block: Float32Array | null): Float32Array | null {
    const { waiting, from } = this;
    const gain = 10 ** (this.decibels() / 20);
    // With nothing to add, the sound stays as it is.
    const fits = (one: Float32Array | null) =>
      one && gain > 1 ? ceiling / (gain * peakOf(one)) : 1;
    // What was held back for a higher volume is not held back for a lower one.
    const free = Math.max(this.free, from / gain);
    const risen = waiting ? free * release : 1;
    this.free = Math.min(1, risen, fits(waiting), fits(block));
    this.from = gain * this.free;
    this.waiting = block;
    if (!waiting) return null;
    const step = (this.from - from) / waiting.length;
    return waiting.map((one, at) => one * (from + step * at));
  }
}

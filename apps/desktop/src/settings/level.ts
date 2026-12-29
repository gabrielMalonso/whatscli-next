import { shapeOf } from '../media/shape.ts';

/** How many levels are on screen, and how long each one takes to pass, in ms. */
const shown = 48;
const each = 100;

/**
 * Draws what the microphone hears as an audio of a conversation: the newest at the right, and the
 * last seconds going by. It draws only while levels come, so it stops with the microphone. With
 * less motion nothing goes by: it is all as high as the voice is now.
 */
export class Flow {
  private readonly path: SVGPathElement;
  private readonly still = matchMedia('(prefers-reduced-motion: reduce)');
  /** One more than those on screen: it comes in from the right. */
  private levels: readonly number[] = [];
  private heard = 0;
  private frame = 0;

  constructor(path: SVGPathElement) {
    this.path = path;
    this.clear();
  }

  hear(level: number): void {
    if (this.still.matches) return this.draw([level]);
    this.levels = [...this.levels.slice(1), level];
    this.heard = performance.now();
    this.frame ||= requestAnimationFrame(this.pass);
  }

  /** Silence, at once. */
  clear(): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.levels = Array.from({ length: shown + 2 }, () => 0);
    this.draw([0]);
  }

  private readonly pass = (time: number): void => {
    const late = (time - this.heard) / each;
    const gone = Math.min(1, Math.max(0, late));
    this.draw(
      Array.from({ length: 2 * shown + 1 }, (_, half) => {
        const place = half / 2 + gone;
        const before = Math.floor(place);
        const from = this.levels[before]!;
        const to = this.levels[before + 1] ?? from;
        return from + (to - from) * (place - before);
      }),
    );
    // None came for a while: what is drawn stays until the next one.
    this.frame = late > 3 ? 0 : requestAnimationFrame(this.pass);
  };

  private draw(levels: readonly number[]): void {
    this.path.setAttribute('d', shapeOf(levels));
  }
}

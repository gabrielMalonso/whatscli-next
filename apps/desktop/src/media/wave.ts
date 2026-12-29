import { ribbon, shapeOf } from './shape.ts';

/** How far the lens reaches, in px of the screen. */
const reach = 13;
/** Closer than this to where it goes, it is there. */
const close = 0.004;

/** Where the audio is at this moment, from 0 to 1. */
export type Now = () => number;

/**
 * Draws one audio. It grows a little where the audio plays and under the mouse, and only then it
 * draws itself frame by frame: while it plays on screen, and until what grew is back. The theme
 * says how much, for each pace; with 0, as with less motion, it only changes as it is told to.
 */
export class Wave {
  private readonly svg: SVGSVGElement;
  private levels: readonly number[] = [];
  private part = 0;
  private playing: Now | null = null;
  /** Where the mouse is. */
  private over: number | null = null;
  private onScreen = true;
  private readonly sight = new IntersectionObserver((entries) => {
    this.onScreen = entries.at(-1)!.isIntersecting;
    this.start();
  });

  private frame = 0;
  private last = 0;
  /** The lens: its place, how much of it there is, and how much of its ripple. */
  private at = 0;
  private grown = 0;
  private beat = 0;
  /** From the theme, and the width of the reach as a part of the audio. */
  private lens = 0;
  private ripple = 0;
  private spread = 1;

  constructor(svg: SVGSVGElement) {
    this.svg = svg;
  }

  /** `playing` is null while it does not play. */
  show(levels: readonly number[], part: number, playing: Now | null): void {
    this.levels = levels;
    // Between two frames it knows better.
    if (!this.frame || !playing) this.part = part;
    if (playing && !this.playing) this.sight.observe(this.svg);
    if (!playing && this.playing) {
      this.sight.disconnect();
      this.onScreen = true;
    }
    this.playing = playing;
    // The pace can be another one by now.
    if (this.frame) this.readPace();
    this.start();
    if (!this.frame) this.draw(0);
  }

  /** The mouse is over this part of it, or nowhere. */
  readonly point = (part: number | null): void => {
    this.over = part;
    this.start();
  };

  stop(): void {
    this.sight.disconnect();
    cancelAnimationFrame(this.frame);
  }

  private get plays(): boolean {
    return this.playing !== null && this.onScreen;
  }

  private start(): void {
    if (this.frame || !(this.plays || this.over !== null || this.grown)) return;
    this.readPace();
    if (!this.lens) return;
    this.spread = reach / (this.svg.clientWidth || ribbon.width);
    this.last = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  private readPace(): void {
    const style = getComputedStyle(this.svg);
    this.lens = Number(style.getPropertyValue('--lens'));
    this.ripple = Number(style.getPropertyValue('--ripple'));
    if (this.lens) return;
    cancelAnimationFrame(this.frame);
    this.frame = this.grown = this.beat = 0;
  }

  private readonly tick = (time: number): void => {
    // After a frame that was late, it goes on from where it was.
    const passed = Math.min(0.05, Math.max(0, (time - this.last) / 1000));
    this.last = time;
    const { plays } = this;
    if (plays) this.part = this.playing!();
    const place = this.over ?? this.part;
    const wanted = plays || this.over !== null ? 1 : 0;
    const ease = 1 - Math.exp(-14 * passed);
    if (this.grown < 0.02) this.at = place;
    this.at += (place - this.at) * Math.min(1, ease * 1.4);
    this.grown += (wanted - this.grown) * ease;
    this.beat += ((plays ? 1 : 0) - this.beat) * ease;
    const rests =
      !plays &&
      Math.abs(wanted - this.grown) < close &&
      Math.abs(place - this.at) < close &&
      this.beat < close;
    if (rests) [this.at, this.grown, this.beat] = [place, wanted, 0];
    this.draw(time / 1000);
    this.frame = rests ? 0 : requestAnimationFrame(this.tick);
  };

  private draw(seconds: number): void {
    const { at, grown, beat, spread } = this;
    const lens = (part: number, level: number): number => {
      const far = (part - at) / spread;
      if (Math.abs(far) > 3) return 0;
      const wave = Math.sin(seconds * 9 + part * 24) * this.ripple * beat;
      const high = this.lens * grown * (1.5 + level * 1.5);
      return high * Math.exp((-far * far) / 2) * (1 + wave);
    };
    const shape = shapeOf(this.levels, grown ? lens : undefined);
    this.svg.querySelector('path')!.setAttribute('d', shape);
    for (const stop of this.svg.querySelectorAll('stop'))
      stop.setAttribute('offset', this.part.toFixed(4));
  }
}

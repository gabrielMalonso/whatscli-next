import type { Message } from '../conversation/message.ts';
import type { Files } from './files.ts';

/** The part of `HTMLAudioElement` used here. */
export type Sound = Pick<
  HTMLAudioElement,
  | 'src'
  | 'currentTime'
  | 'duration'
  | 'defaultPlaybackRate'
  | 'playbackRate'
  | 'paused'
  | 'play'
  | 'pause'
  | 'load'
  | 'removeAttribute'
  | 'addEventListener'
>;
export type Playing = {
  key: string;
  playing: boolean;
  /** Seconds. */
  time: number;
  /** Null until the file says it. */
  length: number | null;
  rate: number;
};
type Next = (key: string) => Message | null;

const rates = [1, 1.5, 2];

/** Plays one audio at a time, and the voice messages that follow it. */
export class Player {
  private readonly listeners = new Set<() => void>();
  private readonly sound: Sound;
  private view: Playing | null = null;
  private rate = 1;
  private next: Next = () => null;
  private files: Files | null = null;
  private release: () => void = () => {};
  /** Audio this system cannot play. */
  private readonly broken = new Set<string>();

  constructor(sound: Sound) {
    this.sound = sound;
    const show = () => this.show();
    for (const event of ['timeupdate', 'play', 'pause', 'durationchange'])
      sound.addEventListener(event, show);
    sound.addEventListener('error', () => {
      if (!this.view || !sound.src) return;
      this.broken.add(this.view.key);
      this.stop();
    });
    sound.addEventListener('ended', () => {
      const following = this.view && this.next(this.view.key);
      if (following && this.files) this.start(this.files, following, this.next);
      else this.stop();
    });
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Null when another audio, or none, is in the player. */
  readonly of = (key: string): Playing | null =>
    this.view?.key === key ? this.view : null;

  readonly isBroken = (key: string): boolean => this.broken.has(key);

  /** Plays, pauses or goes on. `next` finds what follows. */
  toggle(files: Files, message: Message, next: Next): void {
    if (this.view?.key !== message.key) this.start(files, message, next);
    else if (!this.view.playing) this.play();
    else if (this.sound.src) this.sound.pause();
    // Asked for, and not here yet.
    else this.stop();
  }

  seek(time: number): void {
    if (!this.sound.src) return;
    this.sound.currentTime = time;
    this.show();
  }

  faster(): void {
    this.rate = rates[(rates.indexOf(this.rate) + 1) % rates.length]!;
    this.sound.defaultPlaybackRate = this.rate;
    this.sound.playbackRate = this.rate;
    if (this.view) this.view = { ...this.view, rate: this.rate };
    this.tell();
  }

  stop(): void {
    this.empty();
    this.view = null;
    this.tell();
  }

  private empty(): void {
    this.release();
    this.release = () => {};
    if (!this.sound.src) return;
    this.sound.pause();
    this.sound.removeAttribute('src');
    this.sound.load();
  }

  private start(files: Files, message: Message, next: Next): void {
    const { key } = message;
    this.empty();
    this.files = files;
    this.next = next;
    this.view = {
      key,
      playing: true,
      time: 0,
      length: null,
      rate: this.rate,
    };
    const drop = files.want(message, 'audio');
    const check = () => {
      const file = files.get(key);
      if (file?.state === 'failed') this.stop();
      if (file?.state !== 'ready') return;
      stopWaiting();
      this.sound.src = file.url;
      this.play();
    };
    const stopWaiting = files.subscribe(check);
    this.release = () => {
      stopWaiting();
      drop();
    };
    check();
    this.tell();
  }

  private play(): void {
    // Refused without a recent click: it stays paused. A file that cannot play is an `error`.
    this.sound.play().catch(() => this.show());
  }

  private show(): void {
    if (!this.view) return;
    const { currentTime, duration, paused, src } = this.sound;
    // Events of the last file can come while the next one is on its way.
    if (!src) return;
    this.view = {
      ...this.view,
      playing: !paused,
      time: currentTime,
      length: Number.isFinite(duration) ? duration : null,
      rate: this.rate,
    };
    this.tell();
  }

  private tell(): void {
    for (const listener of this.listeners) listener();
  }
}

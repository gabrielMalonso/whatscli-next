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

/** Plays one audio or video at a time, and the voice messages that follow it. */
export class Player {
  private readonly listeners = new Set<() => void>();
  private readonly sound: Sound;
  private view: Playing | null = null;
  private video: Pick<HTMLVideoElement, 'pause'> | null = null;
  /** Of voice messages. A song always plays at 1×. */
  private rate = 1;
  /** That of the settings. */
  private usual = 1;
  /** Where to start, until the file says its length and can be moved in. */
  private from = 0;
  private next: Next = () => null;
  private files: Files | null = null;
  private message: Message | null = null;
  private release: () => void = () => {};
  /** Audio this system cannot play. */
  private readonly broken = new Set<string>();

  /** `onHeard` is told of what can be heard now, not only asked for. */
  constructor(
    sound: Sound,
    onHeard: (account: string, message: Message) => void = () => {},
  ) {
    this.sound = sound;
    sound.addEventListener('playing', () => {
      // An event of the last file can come while the next one is on its way.
      if (this.view && this.files && this.message && sound.src)
        onHeard(this.files.account, this.message);
    });
    const show = () => this.show();
    for (const event of ['timeupdate', 'play', 'pause', 'durationchange'])
      sound.addEventListener(event, show);
    sound.addEventListener('loadedmetadata', () => {
      if (this.from) sound.currentTime = this.from;
      this.from = 0;
      this.show();
    });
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

  /** Where it is at this moment, in seconds: `time` is told only a few times in each one. */
  readonly timeOf = (key: string): number => {
    const { view, from, sound } = this;
    if (view?.key !== key) return 0;
    return from || !sound.src ? view.time : sound.currentTime;
  };

  readonly isBroken = (key: string): boolean => this.broken.has(key);

  /** Plays, pauses or goes on. `next` finds what follows. */
  toggle(files: Files, message: Message, next: Next): void {
    if (this.view?.key !== message.key) this.start(files, message, next);
    else if (!this.view.playing) this.play();
    else if (this.sound.src) this.sound.pause();
    // Asked for, and not here yet.
    else this.stop();
  }

  /** Plays from this second on. */
  playFrom(files: Files, message: Message, next: Next, time: number): void {
    if (this.view?.key !== message.key) this.start(files, message, next, time);
    else if (this.sound.src) {
      this.from = 0;
      this.seek(time);
      this.play();
    } else {
      this.from = time;
      this.view = { ...this.view, time };
      this.tell();
    }
  }

  /** A video started, in its own row. */
  give(video: Pick<HTMLVideoElement, 'pause'>): void {
    if (this.video !== video) this.video?.pause();
    this.video = video;
    this.stop();
  }

  /** That video is no longer in the page. */
  forget(video: Pick<HTMLVideoElement, 'pause'>): void {
    if (this.video === video) this.video = null;
  }

  seek(time: number): void {
    if (!this.sound.src) return;
    this.sound.currentTime = time;
    this.show();
  }

  /** What the settings say, from the next voice message on. Another setting changes nothing here. */
  settle(rate: number): void {
    if (rate === this.usual) return;
    this.usual = this.rate = rate;
  }

  faster(): void {
    this.rate = rates[(rates.indexOf(this.rate) + 1) % rates.length]!;
    this.setRate(this.rate);
    if (this.view) this.view = { ...this.view, rate: this.rate };
    this.tell();
  }

  private setRate(rate: number): void {
    this.sound.defaultPlaybackRate = rate;
    this.sound.playbackRate = rate;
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

  private start(files: Files, message: Message, next: Next, from = 0): void {
    const { key } = message;
    this.empty();
    this.files = files;
    this.message = message;
    this.next = next;
    this.from = from;
    const rate = message.media?.voice ? this.rate : 1;
    this.setRate(rate);
    this.view = {
      key,
      playing: true,
      time: from,
      length: null,
      rate,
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
    this.video?.pause();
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
      time: this.from || currentTime,
      length: Number.isFinite(duration) ? duration : null,
    };
    this.tell();
  }

  private tell(): void {
    for (const listener of this.listeners) listener();
  }
}

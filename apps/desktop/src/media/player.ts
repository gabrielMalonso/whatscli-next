import type { Message } from '../conversation/message.ts';
import { Listeners } from '../listeners.ts';
import { linkCodes } from './files.ts';
import type { Files } from './files.ts';
import { keyOf } from './saves.ts';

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
  account: string;
  key: string;
  /** Null for a sticker. */
  message: Message | null;
  playing: boolean;
  /** Seconds. */
  time: number;
  /** Null until the file says it. */
  length: number | null;
  rate: number;
  /** It was asked for, and by now it is heard. */
  begun: boolean;
  /** Its file came, so it needs the connection no more. */
  here: boolean;
  /** Of a sticker, the address of the picture that begins with its sound. */
  picture: string | null;
};
/** The sound of a sticker, which plays whole and from its start, or not at all. */
export type Short = {
  key: string;
  files: Files;
  /** What names its file there, and what brings it. */
  file: string;
  want: () => () => void;
  /** Another address of the same picture. It begins to move when it is first drawn. */
  picture: string;
  /** When that one can be drawn at once. The sound waits for it. */
  ready: Promise<unknown>;
};
type Track = Omit<Short, 'picture' | 'ready'> & {
  message: Message | null;
  short: Pick<Short, 'picture' | 'ready'> | null;
};
const trackOf = (files: Files, message: Message): Track => ({
  key: message.key,
  files,
  file: message.key,
  want: () => files.want(message, 'audio'),
  message,
  short: null,
});
type Next = (key: string) => Message | null;
/** An audio that waits while a sticker sounds. */
type Aside = { track: Track; next: Next; view: Playing };

const rates = [1, 1.5, 2];

/** Plays one audio or video at a time, and the voice messages that follow it. */
export class Player extends Listeners {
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
  private track: Track | null = null;
  private release: () => void = () => {};
  private aside: Aside | null = null;
  /** Audio this system cannot play. */
  private readonly broken = new Set<string>();
  /** Where each one that did not reach its end was left, in seconds. Before the first one, it was not begun. */
  private readonly left = new Map<string, number>();

  /** `onHeard` is told of what can be heard now, not only asked for. */
  constructor(
    sound: Sound,
    onHeard: (account: string, message: Message) => void = () => {},
  ) {
    super();
    this.sound = sound;
    sound.addEventListener('playing', () => {
      // An event of the last file can come while the next one is on its way.
      const { view, track } = this;
      if (!view || !track || !sound.src) return;
      if (track.message) onHeard(track.files.account, track.message);
      this.view = { ...view, begun: true };
      this.show();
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
      // So that it is not left at its end, whatever the element says of where it is.
      if (this.view) this.view = { ...this.view, length: 0 };
      const following = this.view && this.next(this.view.key);
      if (!following || !this.track) return this.stop();
      const { files } = this.track;
      // Nothing begins to sound by itself long after, when the connection is back.
      const plays = files.online || files.get(following.key)?.state === 'ready';
      this.start(trackOf(files, following), this.next, undefined, plays, true);
    });
  }

  /** Null when another audio, or none, is in the player. */
  readonly of = (account: string, key: string): Playing | null =>
    this.view?.key === key && this.view.account === account ? this.view : null;

  /** The audio that is in the player, wherever its chat is. The sound of a sticker takes no place. */
  readonly audio = (): Playing | null =>
    this.aside ? this.aside.view : this.view?.message ? this.view : null;

  /** Where it is at this moment, in seconds: `time` is told only a few times in each one. */
  readonly timeOf = (account: string, key: string): number => {
    const { from, sound } = this;
    const view = this.of(account, key);
    if (!view) return 0;
    return from || !sound.src ? view.time : sound.currentTime;
  };

  /** Where it would go on from, in seconds. */
  readonly leftAt = (account: string, message: Message): number =>
    this.left.get(keyOf(account, message)) ?? 0;

  readonly isBroken = (key: string): boolean => this.broken.has(key);

  /** Plays, pauses or goes on from where it was left. `next` finds what follows. */
  toggle(files: Files, message: Message, next: Next): void {
    if (this.of(files.account, message.key)) return this.turn();
    this.aside = null;
    this.start(trackOf(files, message), next);
  }

  /** The same for the audio that is in the player. */
  turn(): void {
    const { aside, track, view } = this;
    if (aside) {
      this.aside = null;
      this.start(aside.track, aside.next);
    } else if (!track || !view) return;
    // Its file can have gone meanwhile, with its account.
    else if (!view.playing) {
      if (this.sound.src) this.play();
      // It waits for the connection, and then for another click.
      else if (track.files.online) this.start(track, this.next);
    } else if (this.sound.src) this.sound.pause();
    // Asked for, and not here yet.
    else this.stop();
  }

  /** Plays the audio that is in the player from this second on. */
  turnTo(time: number): void {
    const track = this.aside?.track ?? this.track;
    const next = this.aside?.next ?? this.next;
    if (track?.message) this.playFrom(track.files, track.message, next, time);
  }

  /** Plays the sound of a sticker, once. An audio waits meanwhile, and does not go on by itself. */
  playShort({ picture, ready, ...track }: Short): void {
    const { view } = this;
    if (this.track?.message && view)
      this.aside = {
        track: this.track,
        next: this.next,
        view: { ...view, playing: false },
      };
    this.start(
      { ...track, message: null, short: { picture, ready } },
      () => null,
    );
  }

  /** Plays from this second on. */
  playFrom(files: Files, message: Message, next: Next, time: number): void {
    const view = this.of(files.account, message.key);
    if (!view || (!view.playing && !this.sound.src)) {
      this.aside = null;
      this.start(trackOf(files, message), next, time);
    } else if (this.sound.src) {
      this.from = 0;
      this.seek(time);
      this.play();
    } else {
      this.from = time;
      this.view = { ...view, time };
      this.tell();
    }
  }

  /** A video started, in its own row, or a recording. An audio waits where it is for another click. */
  give(video: Pick<HTMLVideoElement, 'pause'>): void {
    if (this.video !== video) this.video?.pause();
    this.video = video;
    if (this.track?.message && this.sound.src) this.sound.pause();
    else this.stop();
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

  /** Nothing plays any more. An audio that waited for this one is in the player again. */
  stop(): void {
    const { aside } = this;
    this.aside = null;
    if (aside) return this.start(aside.track, aside.next, undefined, false);
    this.empty();
    this.view = null;
    this.tell();
  }

  /** The person does not want the audio any more. */
  close(): void {
    this.aside = null;
    this.stop();
  }

  /** Of a sticker nothing is kept: its sound plays whole or not at all. */
  private leave(): void {
    const { track, view } = this;
    if (!track?.message || !view) return;
    const at = keyOf(track.files.account, track.message);
    const time = this.timeOf(view.account, view.key);
    const over = view.length !== null && time >= view.length;
    if (time >= 1 && !over && !this.broken.has(view.key))
      this.left.set(at, time);
    else this.left.delete(at);
  }

  private empty(): void {
    this.leave();
    this.track = null;
    this.release();
    this.release = () => {};
    if (!this.sound.src) return;
    this.sound.pause();
    this.sound.removeAttribute('src');
    this.sound.load();
  }

  private start(
    track: Track,
    next: Next,
    at?: number,
    plays = true,
    /** After another one, without a click: it waits for a connection instead of giving up. */
    alone = false,
  ): void {
    const { key, files, message, short } = track;
    this.empty();
    const from = at ?? (message ? this.leftAt(files.account, message) : 0);
    this.track = track;
    this.next = next;
    this.from = from;
    const rate = message?.media?.voice ? this.rate : 1;
    this.setRate(rate);
    this.view = {
      account: files.account,
      key,
      message,
      playing: plays,
      time: from,
      length: null,
      rate,
      begun: false,
      here: false,
      picture: short?.picture ?? null,
    };
    const drop = track.want();
    const check = () => {
      const file = files.get(track.file);
      if (file?.state === 'failed') {
        if (!alone || !linkCodes.includes(file.code)) return this.stop();
        if (!this.view?.playing) return;
        this.view = { ...this.view, playing: false };
        this.tell();
      }
      if (file?.state !== 'ready') return;
      stopWaiting();
      const { url } = file;
      const hear = () => {
        // Another one was asked for meanwhile, or none.
        if (this.track !== track) return;
        this.sound.src = url;
        if (this.view) this.view = { ...this.view, here: true };
        if (this.view?.playing) this.play();
      };
      if (short) void short.ready.then(hear, hear);
      else hear();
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
    // Paused, as by a key of the keyboard, its picture would go on without it.
    if (paused && this.track?.short) return this.stop();
    this.view = {
      ...this.view,
      playing: !paused,
      time: this.from || currentTime,
      length: Number.isFinite(duration) ? duration : null,
    };
    this.tell();
  }
}

import { Listeners } from '../listeners.ts';
import { lengthOf, ogg, silence } from './ogg.ts';
import type { Close, Open } from './microphone.ts';

/** In seconds. What is recorded stays in memory. */
export const longest = 15 * 60;
const perSecond = 10;
/** As WhatsApp draws a voice message. */
const bars = 64;

/** One voice message, ready to go. */
export type Voice = { blob: Blob; seconds: number; waveform: string };

export type RecordingView = {
  readonly state:
    | 'empty'
    /** The system asks the person, or the microphone is on its way. */
    | 'opening'
    | 'recording'
    /** Some of it is here, and the microphone is free. */
    | 'held'
    | 'leaving';
  readonly seconds: number;
  /** Ten for each second, from 0 to 1. Always the same list, which grows. */
  readonly levels: readonly number[];
  readonly full: boolean;
  readonly problem: string | null;
  /** Whether both addresses of a person were one chat when it began. */
  readonly joined: boolean;
};

const nothing: RecordingView = {
  state: 'empty',
  seconds: 0,
  levels: [],
  full: false,
  problem: null,
  joined: false,
};

/** In words, why there is no microphone. */
export function whyNot(error: unknown): string {
  switch (error instanceof Error ? error.name : '') {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'Sem acesso ao microfone. Permita nos ajustes de privacidade do sistema.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'Nenhum microfone encontrado.';
    case 'NotSupportedError':
      return 'Não dá para gravar áudio neste sistema.';
    default:
      return 'O microfone não respondeu.';
  }
}

/** The middle of what is in each bar, from 0 to 1. */
export const barsOf = (levels: readonly number[]): number[] =>
  Array.from({ length: bars }, (_, bar) => {
    const from = Math.floor((bar * levels.length) / bars);
    const to = Math.floor(((bar + 1) * levels.length) / bars);
    const some = levels.slice(from, Math.max(from + 1, to));
    return some.reduce((sum, level) => sum + level, 0) / (some.length || 1);
  });

/** Each bar from 0 to 100, in base64. */
const waveformOf = (levels: readonly number[]): string =>
  btoa(
    String.fromCharCode(
      ...barsOf(levels).map((level) => Math.round(level * 100)),
    ),
  );

/** What the person chose in the settings: whether the noise is taken out, and the volume, in dB. */
export type Taste = { clean: boolean; volume: number };

/** One time that the microphone was asked for. */
type Turn = { close: Close | null; givenUp: AbortController };

/** The voice message being recorded in one chat of one account. It never moves to another. */
export class Recording {
  private readonly open: Open;
  private readonly changed: () => void;
  private readonly chosen: () => Taste;
  /** It stays as it was when the recording began. */
  private taste: Taste;
  private view = nothing;
  private packets: Uint8Array[] = [];
  private levels: number[] = [];
  private turn: Turn | null = null;
  /** What was recorded last is still being encoded. */
  private ending = Promise.resolve();

  constructor(open: Open, changed: () => void, chosen: () => Taste) {
    this.open = open;
    this.changed = changed;
    this.chosen = chosen;
    this.taste = chosen();
  }

  readonly snapshot = (): RecordingView => this.view;

  private show(change: Partial<RecordingView>): void {
    this.view = { ...this.view, ...change };
    this.changed();
  }

  /** Asks for the microphone, to begin or to go on. */
  async start(joined: boolean): Promise<void> {
    const { state, full } = this.view;
    if (full || (state !== 'empty' && state !== 'held')) return;
    const turn: Turn = { close: null, givenUp: new AbortController() };
    this.turn = turn;
    if (state === 'empty') this.taste = this.chosen();
    // What comes late belongs to what was being recorded, also after another one began.
    const { packets, levels, taste } = this;
    this.show({
      state: 'opening',
      problem: null,
      levels,
      joined: state === 'held' ? this.view.joined : joined,
    });
    try {
      await this.ending;
      if (this.turn !== turn) return;
      let joins = packets.length > 0;
      const close = await this.open(
        taste.clean,
        () => taste.volume,
        {
          packet: (packet) => {
            if (!turn.close) return;
            if (joins) packets.push(silence);
            joins = false;
            packets.push(packet);
          },
          // Also after a pause, until the last of the sound is here.
          level: (level) => {
            if (!turn.close) return;
            if (levels.length < longest * perSecond) {
              levels.push(level);
              if (this.levels === levels)
                this.show({ seconds: levels.length / perSecond });
            }
            if (this.turn !== turn || levels.length < longest * perSecond)
              return;
            void this.pause(`O limite é de ${longest / 60} minutos.`);
            this.show({ full: true });
          },
          lost: () => {
            if (this.turn === turn)
              void this.pause(
                'O microfone parou. O que foi gravado está aqui.',
              );
          },
        },
        turn.givenUp.signal,
      );
      // It was given up while the system asked.
      if (this.turn !== turn) return void close();
      turn.close = close;
      this.show({ state: 'recording' });
    } catch (error) {
      if (this.turn === turn) void this.pause(whyNot(error));
    }
  }

  /** Frees the microphone and keeps what was recorded. Ends once all of it is here. */
  pause(problem: string | null = null): Promise<void> {
    const { turn } = this;
    if (!turn) return this.ending;
    this.turn = null;
    const { levels } = this;
    turn.givenUp.abort();
    this.ending = turn.close?.().catch(() => {}) ?? this.ending;
    if (levels.length || turn.close) this.show({ state: 'held', problem });
    else this.empty(problem);
    // The first of the sound may still be on its way.
    if (!levels.length)
      void this.ending.then(() => {
        if (this.levels === levels && !levels.length && !this.turn)
          this.empty(this.view.problem);
      });
    return this.ending;
  }

  private empty(problem: string | null = null): void {
    this.packets = [];
    this.levels = [];
    this.view = nothing;
    this.show({ problem });
  }

  /** The person threw it away. */
  discard(): void {
    if (this.view.state === 'leaving') return;
    void this.pause();
    this.empty();
  }

  /** Says why it cannot go now. It stays. */
  refuse(problem: string, joined: boolean): void {
    void this.pause();
    this.show({ problem, joined });
  }

  warn(problem: string | null): void {
    this.show({ problem });
  }

  /** What there is so far, to be heard. */
  async file(): Promise<Blob> {
    await this.pause();
    return ogg(this.packets);
  }

  /** Hands it over once, whole, and is empty again. */
  async leave(take: (voice: Voice) => void): Promise<void> {
    void this.pause();
    if (this.view.state !== 'held') return;
    this.show({ state: 'leaving', problem: null });
    await this.ending;
    const { packets, levels } = this;
    if (packets.length)
      take({
        blob: ogg(packets),
        seconds: Math.max(1, Math.round(lengthOf(packets))),
        waveform: waveformOf(levels),
      });
    this.empty(packets.length ? null : 'Nada foi gravado.');
  }
}

/** Those of every chat of every account, in memory only. */
export class Recordings extends Listeners {
  private readonly open: Open;
  private readonly chosen: () => Taste;
  private readonly hold: (waits: boolean) => void;
  private readonly all = new Map<string, Recording>();
  private kept = false;

  constructor(open: Open, hold: (waits: boolean) => void, chosen: () => Taste) {
    super();
    this.open = open;
    this.chosen = chosen;
    this.hold = hold;
  }

  /** Whether closing the app would lose one. */
  readonly holds = (): boolean => this.kept;

  /** Whether the microphone is open, or on its way. */
  live(): boolean {
    return [...this.all.values()].some((one) =>
      ['opening', 'recording'].includes(one.snapshot().state),
    );
  }

  /** Something covers the chat on screen. */
  pause(): void {
    for (const one of this.all.values()) void one.pause();
  }

  /** Whether one waits in a chat to be sent. */
  readonly waits = (account: string, jids: readonly string[]): boolean =>
    jids.some(
      (jid) => this.all.get(`${account} ${jid}`)?.snapshot().state === 'held',
    );

  /** Where one waits in the chats of an account. */
  readonly unsent = (account: string): readonly string[] =>
    [...this.all].flatMap(([key, one]) => {
      const [of, jid] = key.split(' ') as [string, string];
      return of === account && one.snapshot().state === 'held' ? [jid] : [];
    });

  /** That of a chat, under whichever of its addresses it began. */
  of(account: string, jids: readonly string[]): Recording {
    const known = jids
      .map((jid) => this.all.get(`${account} ${jid}`))
      .filter((one) => one !== undefined);
    const found =
      known.find((one) => one.snapshot().state !== 'empty') ?? known[0];
    if (found) return found;
    const made = new Recording(this.open, () => this.changed(), this.chosen);
    this.all.set(`${account} ${jids[0]}`, made);
    return made;
  }

  private changed(): void {
    const kept = [...this.all.values()].some(
      (one) => one.snapshot().state !== 'empty',
    );
    if (kept !== this.kept) this.hold((this.kept = kept));
    this.tell();
  }
}

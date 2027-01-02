import type { Socket } from 'node:net';
import type { AudioPlayer, Call } from 'baileys-voip';
import type { RecoveryClock } from './health.js';

/** 60 ms of sound: 960 samples of 16 bits, little-endian, one channel, 16 kHz. */
export const BLOCK_BYTES = 1920;
export const BLOCK_MS = 60;
/** What may wait for the client, and how far ahead of the clock its sound may go to the engine. */
export const MAX_BLOCKS = 3;
/** Without a block for this long after the last one ended, silence goes in its place. */
export const PATIENCE_MS = 120;
/** How many blocks tell a delay that stays from one that passes: about a second. */
export const SETTLES = 16;
/** A client that sends more than can be used is read again only after this. */
const BREATH_MS = 20;
/** What the client may still take to read the end. */
const LEAVE_MS = 1000;

/** Where the engine takes the sound of this side. */
type Sink = { ready(): boolean; writeFrame(frame: Int16Array): void };

const ignore = (): void => {};

/** Joins pieces of any length, and gives the whole blocks. */
function cutter(): (piece: Buffer) => Buffer[] {
  let rest: Buffer = Buffer.alloc(0);
  return (piece) => {
    const all = rest.length ? Buffer.concat([rest, piece]) : piece;
    const end = all.length - (all.length % BLOCK_BYTES);
    // A copy, or it would hold the whole piece.
    rest = Buffer.from(all.subarray(end));
    return Array.from({ length: end / BLOCK_BYTES }, (_, at) =>
      all.subarray(at * BLOCK_BYTES, (at + 1) * BLOCK_BYTES),
    );
  };
}
const samplesOf = (block: Buffer) =>
  Int16Array.from({ length: BLOCK_BYTES / 2 }, (_, at) =>
    block.readInt16LE(at * 2),
  );

type Options = {
  clock: Pick<RecoveryClock, 'schedule'>;
  /** The client gave a sign of life. */
  sign: () => void;
  /** Never goes back, as the time of the day can. */
  now: () => number;
};

/**
 * The sound of one call, between the engine and the one client that has it. It is passed on and
 * never kept: what does not fit is thrown away whole, the oldest first.
 */
class CallSound {
  #isMuted = false;
  #isOver = false;
  #call: Call | undefined;
  #sink: Sink | undefined;
  #failed: () => void = ignore;
  /** When what the engine was given ends. */
  #due = 0;
  #least = Infinity;
  #heard = 0;
  #cancelSilence: (() => void) | undefined;
  #told: Promise<void> = Promise.resolve();
  #hear: ((block: Buffer) => void) | undefined;
  #leave: (() => void) | undefined;

  constructor(private readonly options: Options) {}

  get isMuted(): boolean {
    return this.#isMuted;
  }

  /** Joins it to the call of the engine, whose errors end here as `failed`. */
  attach(call: Call, failed: () => void): void {
    this.#call = call;
    // An `AudioPlayer` of the engine has a clock of its own, which would add up to a block of delay.
    const player = {
      subscribe: (sink: Sink) => (this.#sink = sink),
      unsubscribe: () => (this.#sink = undefined),
    };
    // eslint-disable-next-line no-restricted-syntax -- the class has private fields, and a call uses only these two methods
    call.subscribe(player as unknown as AudioPlayer);
    // The engine gives pieces of 20 ms, without a pause and with silence when nobody speaks.
    const cut = cutter();
    call.receiver.subscribe().on('data', (piece: Buffer) => {
      for (const block of cut(piece)) this.#hear?.(block);
    });
    this.#failed = failed;
    const begin = () => {
      // The engine can still become active while it hangs up.
      if (this.#isOver) return;
      this.#give();
      if (this.#isMuted) this.#tell().catch(ignore);
    };
    if (`${call.status}` === 'active') begin();
    else call.once('active', begin);
  }

  /** Cuts the sound here at once, and then tells the other side. */
  async mute(value: boolean): Promise<void> {
    this.#isMuted = value;
    if (this.#sink?.ready()) await this.#tell();
  }
  /** One at a time, so that the last one asked for is the last one told. */
  #tell(): Promise<void> {
    const told = this.#told
      .catch(ignore)
      .then(() => this.#call?.setMuted(this.#isMuted));
    this.#told = told;
    return told;
  }

  /** Gives the engine a block, or silence. It stops sending when its source stops. */
  #give(block?: Buffer): void {
    this.#cancelSilence?.();
    this.#cancelSilence = undefined;
    if (this.#isOver || !this.#sink?.ready()) return;
    const now = this.options.now();
    this.#due = Math.max(this.#due, now) + BLOCK_MS;
    try {
      this.#sink.writeFrame(
        block && !this.#isMuted
          ? samplesOf(block)
          : new Int16Array(BLOCK_BYTES / 2),
      );
    } catch {
      return this.#failed();
    }
    this.#cancelSilence = this.options.clock.schedule(
      () => this.#give(),
      this.#due - now + (block ? PATIENCE_MS : 0),
    );
  }
  /**
   * The engine sends each block at once, and the other side plays them one after another. So each
   * one given ahead of time is a delay that stays until the end of the call.
   */
  #speak(blocks: Buffer[]): void {
    // Before the call is active nobody hears it, and later it would be old.
    if (!blocks.length || !this.#sink?.ready()) return;
    const ahead = Math.max(0, this.#due - this.options.now());
    let room = Math.floor(MAX_BLOCKS - ahead / BLOCK_MS);
    this.#least = Math.min(this.#least, ahead);
    if (++this.#heard === SETTLES) {
      if (this.#least >= BLOCK_MS) room = Math.min(room, blocks.length - 1);
      this.#heard = 0;
      this.#least = Infinity;
    }
    if (room > 0) for (const block of blocks.slice(-room)) this.#give(block);
  }

  /**
   * Passes the sound to and from this client, which takes the place of the one before, until either
   * leaves. `early` is what came right after its request.
   */
  join(client: Socket, early: Buffer): Promise<void> {
    this.#leave?.();
    return new Promise((done) => {
      const cut = cutter();
      const waiting: Buffer[] = [];
      let cancelBreath: (() => void) | undefined;
      const next = () => {
        if (waiting.length && !client.writableLength && client.writable)
          client.write(waiting.shift()!, next);
      };
      const hear = (block: Buffer) => {
        waiting.push(block);
        const parked = waiting.length + (client.writableLength ? 1 : 0);
        if (parked > MAX_BLOCKS) waiting.shift();
        next();
      };
      const take = (piece: Buffer) => {
        this.options.sign();
        const blocks = cut(piece);
        this.#speak(blocks);
        if (blocks.length <= MAX_BLOCKS) return;
        client.pause();
        cancelBreath = this.options.clock.schedule(
          () => client.resume(),
          BREATH_MS,
        );
      };
      const leave = () => {
        if (this.#leave !== leave) return;
        this.#leave = undefined;
        this.#hear = undefined;
        cancelBreath?.();
        client.off('data', take);
        client.off('close', leave);
        // What still comes is thrown away, or the client would see an error in place of the end.
        client.resume();
        client.end();
        const late = setTimeout(() => client.destroy(), LEAVE_MS);
        client.once('close', () => clearTimeout(late));
        done();
      };
      this.#leave = leave;
      // It lasts as long as the call, which has its own limits.
      client.setTimeout(0);
      if (this.#isOver || client.destroyed) return leave();
      this.#hear = hear;
      client.on('close', leave);
      client.on('data', take);
      client.resume();
      take(early);
    });
  }

  close(): void {
    this.#isOver = true;
    this.#cancelSilence?.();
    this.#leave?.();
  }
}

/** The answer to `call-audio`. After it, its connection has only sound. */
export class CallAudio {
  constructor(
    readonly data: unknown,
    /** Call it once `data` was written. Ends with the connection. */
    readonly open: (client: Socket, early: Buffer) => Promise<void>,
  ) {}
}

/** The sound of each call of this runtime, from when it rings until it is over. */
export function callSounds({
  now = () => performance.now(),
  ...options
}: Omit<Options, 'now'> & Partial<Pick<Options, 'now'>>) {
  const sounds = new Map<string, CallSound>();
  return {
    of(id: string): CallSound {
      let sound = sounds.get(id);
      if (!sound) sounds.set(id, (sound = new CallSound({ ...options, now })));
      return sound;
    },
    close(id: string): void {
      sounds.get(id)?.close();
      sounds.delete(id);
    },
  };
}

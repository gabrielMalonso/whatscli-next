import type { BridgeEvent, Call } from '../bridge.ts';
import { isChange } from '../bridge.ts';
import { outcomeOf } from '../conversation/writing.ts';
import { record as fields } from '../json.ts';

/** An acceptance that comes later than this makes no sound: nobody waits for it any more. */
const late = 60_000;
/** One sound stands for all that is accepted within this time. */
const together = 1000;

/**
 * Makes a sound when WhatsApp accepts what was written here. What agents and other devices send
 * is never told to it, nor are a reaction, an edit or a forward.
 */
export class SentSound {
  private on = false;
  private last = -Infinity;
  /** What leaves in one press, such as many photos: one sound is for all of it. */
  private press: { heard: boolean } | null = null;
  private readonly waiting = new Map<
    string,
    { press: { heard: boolean }; sent: { account: string; at: number } | null }
  >();
  private checking = false;
  private again = false;
  private readonly call: Call;
  private readonly play: () => void;
  private readonly now: () => number;

  constructor(call: Call, play: () => void, now: () => number = Date.now) {
    this.call = call;
    this.play = play;
    this.now = now;
  }

  turn(on: boolean): void {
    this.on = on;
    if (!on) this.waiting.clear();
  }

  /** The person sent it now. All that is told before the page goes on is of the same press. */
  leaves(key: string): void {
    if (!this.on) return;
    if (!this.press) {
      this.press = { heard: false };
      queueMicrotask(() => (this.press = null));
    }
    this.waiting.set(key, { press: this.press, sent: null });
  }

  /** What the runtime answered for a key. */
  learned(
    account: string,
    key: string,
    outcome: ReturnType<typeof outcomeOf>,
  ): void {
    const one = this.waiting.get(key);
    if (!one) return;
    if (outcome === 'sent') {
      one.sent ??= { account, at: this.now() };
      // WhatsApp can have accepted it before this answer came.
      void this.check();
      return;
    }
    this.waiting.delete(key);
    if (outcome === 'uncertain' || one.press.heard) return;
    one.press.heard = true;
    const now = this.now();
    if (now - this.last < together) return;
    this.last = now;
    try {
      this.play();
    } catch {
      // Without a sound, the message was accepted all the same.
    }
  }

  readonly receive = (event: BridgeEvent): void => {
    if (isChange(event)) void this.check();
  };

  /** Asks what came of those without an acceptance. It only reads. */
  private async check(): Promise<void> {
    this.again = true;
    if (this.checking) return;
    this.checking = true;
    while (this.again) {
      this.again = false;
      for (const [key, { sent }] of this.waiting) {
        if (!sent) continue;
        if (this.now() - sent.at > late) {
          this.waiting.delete(key);
          continue;
        }
        try {
          const command = { command: 'request', key } as const;
          const record = fields(await this.call(sent.account, command));
          if (outcomeOf(record) === 'accepted')
            this.learned(sent.account, key, 'accepted');
        } catch {
          // The next change asks again.
        }
      }
    }
    this.checking = false;
  }
}

/** Two soft notes, drawn here: there is no file. */
export function chime(): void {
  const context = new AudioContext();
  const start = context.currentTime + 0.02;
  for (const [frequency, after] of [
    [587, 0],
    [880, 0.07],
  ] as const) {
    const note = context.createOscillator();
    const volume = context.createGain();
    note.frequency.value = frequency;
    const at = start + after;
    volume.gain.setValueAtTime(0, at);
    volume.gain.linearRampToValueAtTime(0.07, at + 0.008);
    volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.16);
    note.connect(volume).connect(context.destination);
    note.start(at);
    note.stop(at + 0.17);
  }
  // Also when the system lets nothing play: an open one keeps the sound of the computer awake.
  setTimeout(() => void context.close(), 600);
}

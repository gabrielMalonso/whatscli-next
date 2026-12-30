import { DisconnectReason, S_WHATSAPP_NET } from 'baileys';
import type { WASocket } from 'baileys';
import type { RecoveryClock } from './health.js';

/** After this long without anything from WhatsApp, it is asked for a sign of life. */
export const SILENCE_MS = 15_000;
/** For how long anything at all may come after that, before the connection counts as lost. */
export const SIGN_MS = 15_000;
/** A timer this late says that the process was stopped, and what came meanwhile is not read yet. */
const LATE_MS = 1_000;

/**
 * Ends a connection that died without a word, while it is open. The SDK has a ping of its own,
 * every 30 s, but it counts only the answer to that ping: with a shorter time it would also end a
 * slow connection where other things keep coming. This goes away once the SDK counts anything
 * that comes as a sign of life, and `keepAliveIntervalMs` alone can be 15 s.
 */
export function watchSilence(
  { ws, ev, query, generateMessageTag, end }: WASocket,
  clock: RecoveryClock,
  isOwner: () => boolean,
): void {
  let heard = clock.now();
  let sign = false;
  let cancel: (() => void) | undefined;
  const wait = (then: () => void, delay: number): void => {
    cancel = clock.schedule(() => {
      // Another socket took its place, or the runtime is stopping.
      if (isOwner()) then();
    }, delay);
  };
  const look = (): void => {
    // The clock of the computer can go back.
    heard = Math.min(heard, clock.now());
    const quiet = clock.now() - heard;
    if (quiet < SILENCE_MS) return wait(look, SILENCE_MS - quiet);
    ask();
  };
  const ask = (): void => {
    sign = false;
    const asked = clock.now();
    const id = generateMessageTag();
    const attrs = { id, to: S_WHATSAPP_NET, type: 'get', xmlns: 'w:p' };
    const ping = { tag: 'iq', attrs, content: [{ tag: 'ping', attrs: {} }] };
    // Whatever comes is heard below, also an error; and nothing coming is what the timer is for.
    query(ping, SIGN_MS).catch(() => undefined);
    wait(() => {
      if (sign) return look();
      if (clock.now() - asked > SIGN_MS + LATE_MS) return ask();
      const output = { statusCode: DisconnectReason.connectionLost };
      const lost = Object.assign(new Error('Connection was lost'), { output });
      void end(lost).catch(() => undefined);
    }, SIGN_MS);
  };
  ws.on('frame', () => {
    heard = clock.now();
    sign = true;
  });
  ev.on('connection.update', ({ connection }) => {
    // Most updates tell something else of the same connection.
    if (!connection) return;
    cancel?.();
    if (connection !== 'open') return;
    heard = clock.now();
    look();
  });
}

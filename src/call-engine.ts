import type { WASocket } from 'baileys';
import type { CallManager, CallManagerOptions } from 'baileys-voip';
import pino from 'pino';
import { CommandError } from './errors.js';

/**
 * Loads the engine of calls and joins it to one socket: the only module that knows `baileys-voip`.
 * From here on the engine sees every `<call>` stanza of that socket, in place of the handler that
 * was there. Listen to its `error`, which goes nowhere else, and wait for its `destroy()` before
 * another on the same socket: one that ends later would take out the handler of the new one.
 *
 * Nothing of it is loaded before this. Where its native file or its WebAssembly does not load, this
 * refuses with the reason `calls-unavailable`, and no handler of it stays in the socket.
 */
export async function createCallEngine(
  sock: WASocket,
  options?: CallManagerOptions,
): Promise<CallManager> {
  let manager: CallManager | undefined;
  try {
    // The engine itself asks for it only inside a call, when it is late to refuse one.
    await import('node-datachannel');
    const { createCallManager } = await import('baileys-voip');
    // Its log has numbers and stanzas.
    const logger = pino({ level: 'silent' });
    manager = createCallManager({ ...sock, logger }, options);
    manager.on('error', ignore);
    // Not public, and there is no other way to know that the WebAssembly loaded.
    await manager['ready'];
    manager.off('error', ignore);
    return manager;
  } catch (cause) {
    await manager?.destroy();
    throw new CommandError(
      'PRECONDITION_FAILED',
      'Calls are unavailable here: their engine did not load',
      { cause, details: { reason: 'calls-unavailable' } },
    );
  }
}

/** What fails as it loads is told by the refusal. */
const ignore = (): void => {};

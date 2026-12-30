import { makeEventBuffer } from 'baileys';
import type { UserFacingSocketConfig, WASocket } from 'baileys';
import { pino } from 'pino';
import { createRuntime } from '../../src/runtime.js';
import { appStateSeam } from './app-state.js';

/**
 * A runtime on a data directory, connected to a fake socket: `methods` gives
 * what the test needs of the socket beside its events and its end. A change of
 * a chat goes one at a time through the `appPatch` of the test.
 */
export function connected(
  directory: string,
  methods: (
    appState: ReturnType<typeof appStateSeam>,
    config: UserFacingSocketConfig,
  ) => Partial<WASocket>,
  options: { allowedJid?: string } = {},
) {
  const ev = makeEventBuffer(pino({ level: 'silent' }));
  const appState = appStateSeam();
  const runtime = createRuntime(
    { dataDir: directory, connect: true, ...options },
    (config) => {
      appState.connect(config);
      return {
        ev,
        ws: { isClosed: true },
        ...appState.one,
        end: () => ev.emit('connection.update', { connection: 'close' }),
        ...methods(appState, config),
      } as unknown as WASocket;
    },
  );
  runtime.start();
  ev.emit('connection.update', { connection: 'open' });
  return {
    directory,
    runtime,
    ev,
    appState,
    close: async () => {
      await runtime.close();
      ev.destroy();
    },
  };
}

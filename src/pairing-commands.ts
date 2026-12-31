import type { AuthenticationCreds, WASocket } from 'baileys';
import { hasLinkedCredentials } from './auth.js';
import { CommandError } from './errors.js';
import type { Recovery } from './health.js';
import type { PairingCommand } from './pairing-request.js';
import { showPairingQr, unlinkDevice } from './pairing.js';
import type { Relink } from './relink.js';

type Source = {
  directory: string;
  creds: () => AuthenticationCreds;
  /** Refuses the number of another account. */
  checkAccount: (phone: string) => void;
  /** The connection of a new account that waits for the phone, with its QR. */
  waiting: () => { socket: WASocket | undefined; qr: string | undefined };
  relink: Relink;
  isOut: () => boolean;
  connected: () => WASocket;
  closed: () => Promise<void>;
  /** WhatsApp confirmed that the device is out. */
  heardOut: () => void;
};

const RELINKING = [
  'The account is being linked again; wait, or cancel it first',
  { reason: 'relink-active', next: 'status' },
] as const;

/** What links the account, and takes it out. */
export async function pairing(
  command: PairingCommand,
  source: Source,
): Promise<unknown> {
  const { relink, checkAccount, isOut } = source;
  const waiting = () =>
    relink.active || hasLinkedCredentials(source.creds())
      ? { socket: relink.socket, qr: relink.qr }
      : source.waiting();
  switch (command.command) {
    case 'pair-qr':
      relink.asked();
      return showPairingQr(
        () => {
          const { socket, qr } = waiting();
          return socket && qr;
        },
        source.directory,
        command.inline === true,
      );
    case 'pair-code': {
      relink.asked();
      const { socket, qr } = waiting();
      if (!socket || !qr)
        throw new CommandError(
          'PRECONDITION_FAILED',
          'Wait for qrAvailable on an unpaired connection',
        );
      if (relink.active) checkAccount(command.phone);
      return {
        code: await socket.requestPairingCode(command.phone),
        sensitive: true,
      };
    }
    case 'relink':
      checkAccount(command.phone);
      if (command.cancel) {
        const cancelled = await relink.cancel();
        return { cancelled, relink: relink.view() };
      }
      relink.start();
      return { relink: relink.view() };
    case 'unlink': {
      checkAccount(command.phone);
      if (relink.active)
        throw new CommandError('PRECONDITION_FAILED', RELINKING[0], {
          details: RELINKING[1],
        });
      if (isOut()) return { unlinked: true, alreadyUnlinked: true };
      await unlinkDevice(
        source.connected(),
        source.creds().me!.id,
        source.closed(),
        isOut,
      );
      source.heardOut();
      return { unlinked: true };
    }
  }
}

/** Why the runtime does not connect again when it is asked to. */
export function refuseReconnect(
  network: boolean,
  stopped: boolean,
  { state, reason }: Recovery,
  relinking: boolean,
): void {
  const refuse = (message: string, details?: Record<string, string>) => {
    throw new CommandError(
      'PRECONDITION_FAILED',
      message,
      details && { details },
    );
  };
  if (!network)
    refuse(
      'Network access is disabled; restart without --offline (probe: use --connect)',
    );
  if (stopped) refuse('Runtime is stopping', { reason: 'runtime-stopping' });
  if (relinking) refuse(...RELINKING);
  if (
    state === 'intervention-required' &&
    (reason === 'socket-creation-failed' || reason === 'socket-end-failed')
  )
    refuse(
      'Socket creation/cleanup failed; investigate and restart the runtime',
    );
}

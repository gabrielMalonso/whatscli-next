import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { DisconnectReason, S_WHATSAPP_NET } from 'baileys';
import type { WASocket } from 'baileys';
import { toBuffer } from 'qrcode';
import { CommandError } from './errors.js';

/** For WhatsApp to answer that the device is out. */
const UNLINK_ANSWER_MS = 20_000;
/** For the connection to end after that answer, or in its place. */
const UNLINK_CLOSE_MS = 3_000;

const pairingQr = (payload: string): Promise<Buffer> =>
  toBuffer(payload, {
    type: 'png',
    errorCorrectionLevel: 'M',
    margin: 4,
    scale: 6,
  });

/** Create an owner-only QR image inside the already validated session directory. */
export async function savePairingQr(
  payload: string,
  directory: string,
): Promise<string> {
  const png = await pairingQr(payload);
  const path = join(directory, `pairing-${randomUUID()}.png`);
  await writeFile(path, png, { flag: 'wx', mode: 0o600 });
  return path;
}

/** The answer to `pair-qr`. Whoever scans the image links the account, so `inline` leaves no file. */
export async function showPairingQr(
  current: () => string | undefined,
  directory: string,
  inline: boolean,
): Promise<Record<string, unknown>> {
  const payload = current();
  if (!payload)
    throw new CommandError(
      'PRECONDITION_FAILED',
      'Wait for qrAvailable on an unpaired connection',
    );
  const image = inline
    ? { png: (await pairingQr(payload)).toString('base64') }
    : { imagePath: await savePairingQr(payload, directory) };
  if (current() !== payload)
    throw new CommandError(
      'PRECONDITION_FAILED',
      'QR changed during rendering; request a fresh pair-qr',
    );
  return { ...image, sensitive: true, generatedAt: Date.now() };
}

/**
 * Takes this device out of the account's linked devices, as "Log out" does in WhatsApp Web. The
 * SDK's own `logout` does not wait for an answer and reports success by itself. Here only the
 * answer of WhatsApp counts, or a connection that it ended because the device is out.
 */
export async function unlinkDevice(
  socket: WASocket,
  jid: string,
  closed: Promise<void>,
  isOut: () => boolean,
): Promise<void> {
  const ended = () =>
    Promise.race([closed, delay(UNLINK_CLOSE_MS, undefined, { ref: false })]);
  const asked = socket.query(
    {
      tag: 'iq',
      attrs: { to: S_WHATSAPP_NET, type: 'set', xmlns: 'md' },
      content: [
        {
          tag: 'remove-companion-device',
          attrs: { jid, reason: 'user_initiated' },
        },
      ],
    },
    UNLINK_ANSWER_MS,
  );
  try {
    // WhatsApp can end the connection before it answers, and the SDK would still wait.
    const over = closed.then(() => Promise.reject(new Error('Closed')));
    await Promise.race([asked, over]);
  } catch {
    await ended();
    if (isOut()) return;
    throw new CommandError(
      'UNKNOWN',
      'WhatsApp did not confirm that this device was unlinked. Check status, or the linked devices on the phone',
      { details: { reason: 'unlink-unconfirmed', next: 'status' } },
    );
  }
  // The same end as when the phone unlinks it, so nothing tries to connect again.
  void socket
    .end(
      Object.assign(new Error('Unlinked'), {
        output: { statusCode: DisconnectReason.loggedOut },
      }),
    )
    .catch(() => undefined);
  await ended();
}

import { CommandError } from './errors.js';
import { string } from './request-fields.js';

export type PairingCommand =
  /** `inline`, over the socket only: the image itself, and no file. */
  | { command: 'pair-qr'; inline?: true }
  | { command: 'pair-code'; phone: string }
  /** Over the socket only: takes this device out of the account with that number. */
  | { command: 'unlink'; phone: string }
  /** Links again the account with that number, which WhatsApp took this device out of. */
  | { command: 'relink'; phone: string; cancel?: true };

export function pairingCommand(
  command: PairingCommand['command'],
  value: Record<string, unknown>,
): PairingCommand {
  if (command === 'pair-qr') {
    if (value.inline !== undefined && value.inline !== true)
      throw new CommandError('INVALID_ARGUMENT', 'inline must be true');
    return { command, ...(value.inline ? { inline: true } : {}) };
  }
  const phone = string(value.phone, 'phone');
  if (!/^[1-9]\d{7,14}$/.test(phone))
    throw new CommandError(
      'INVALID_ARGUMENT',
      'phone must contain country code and digits only',
    );
  if (command !== 'relink') return { command, phone };
  if (value.cancel !== undefined && value.cancel !== true)
    throw new CommandError('INVALID_ARGUMENT', 'cancel must be true');
  return { command, phone, ...(value.cancel ? { cancel: true } : {}) };
}

import { CommandError } from './errors.js';
import { isLid, isPn, recipientJid } from './identity.js';
import { string } from './request-fields.js';

/** Over the socket only: the CLI shows calls, and has no command for these (docs/decisions.md). */
export type CallCommand =
  /** Calls one person. */
  | { command: 'call-start'; key: string; jid: string }
  /** For the `id` of a call, as `calls` has it. */
  | { command: 'call-answer' | 'call-reject' | 'call-hangup'; callId: string };

export function callCommand(
  command: CallCommand['command'],
  value: Record<string, unknown>,
): CallCommand {
  if (command !== 'call-start')
    return { command, callId: string(value.callId, 'callId') };
  const jid = recipientJid(string(value.jid, 'jid'));
  if (!isPn(jid) && !isLid(jid))
    throw new CommandError(
      'INVALID_ARGUMENT',
      'A call needs the exact JID of one person',
    );
  return { command, jid, key: string(value.key, 'key') };
}

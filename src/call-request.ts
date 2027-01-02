import { CommandError } from './errors.js';
import { isLid, isPn, recipientJid } from './identity.js';
import { boolean, string } from './request-fields.js';

/** Over the socket only: the CLI shows calls, and has no command for these (docs/decisions.md). */
export type CallCommand =
  /** Calls one person. */
  | { command: 'call-start'; key: string; jid: string }
  /** For the `id` of a call, as `calls` has it. */
  | { command: 'call-answer' | 'call-reject' | 'call-hangup'; callId: string }
  | { command: 'call-mute'; callId: string; value: boolean }
  /** Its connection then has only the sound of the call, both ways. */
  | { command: 'call-audio'; callId: string };

export function callCommand(
  command: CallCommand['command'],
  value: Record<string, unknown>,
): CallCommand {
  if (command !== 'call-start') {
    const callId = string(value.callId, 'callId');
    return command === 'call-mute'
      ? { command, callId, value: boolean(value.value, 'value') }
      : { command, callId };
  }
  const jid = recipientJid(string(value.jid, 'jid'));
  if (!isPn(jid) && !isLid(jid))
    throw new CommandError(
      'INVALID_ARGUMENT',
      'A call needs the exact JID of one person',
    );
  return { command, jid, key: string(value.key, 'key') };
}

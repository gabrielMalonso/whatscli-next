import { DisconnectReason } from 'baileys';

/**
 * Whether an error of the SDK's `sendMessage` proves that the message was never written to the
 * connection. Writing it is the last step of the SDK that can fail, after every question that it
 * asks WhatsApp: who is in the group, which devices people have and their keys. A failure of the
 * writing itself proves nothing, and looks different.
 */
export function neverWritten(error: unknown): boolean {
  // The code of a connection that closed while a question waited for its answer.
  if (typeof error === 'number') return true;
  if (!(error instanceof Error)) return false;
  const { output, data } = error as {
    output?: { statusCode?: number };
    data?: { msgId?: unknown } | null;
  };
  // The SDK writes nothing to a connection that is not open.
  if (output?.statusCode === DisconnectReason.connectionClosed) return true;
  // A question without an answer. The writing can time out too, and then names no question.
  return (
    output?.statusCode === DisconnectReason.timedOut &&
    typeof data?.msgId === 'string'
  );
}

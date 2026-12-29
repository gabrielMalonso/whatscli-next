import type { Call } from '../bridge.ts';
import { rows } from '../conversation/message.ts';
import type { Message } from '../conversation/message.ts';
import { record } from '../json.ts';
import { list, text } from '../list/rows.ts';

type Seen = { jid: string; read: boolean };

/** Others can arrive or go while it is asked, so its neighbors come too. */
const around = 10;

/**
 * Who was seen to receive an own message of a group, and whether they read it. `index` is its
 * place in the chat, newest first. Null when the runtime does not say, as an older one.
 */
export async function seenBy(
  call: Call,
  account: string,
  { jid, id }: Pick<Message, 'jid' | 'id'>,
  index: number,
): Promise<Seen[] | null> {
  const answer = await call(account, {
    command: 'messages',
    jid,
    limit: 2 * around,
    offset: Math.max(0, index - around),
    include: ['receipt-people'],
  });
  const own = rows(answer).find((row) => row.id === id && row.fromMe === true);
  const people = record(own?.receipts)?.people;
  if (!Array.isArray(people)) return null;
  return list(people).flatMap((value) => {
    const row = record(value);
    const person = text(row?.jid);
    return person === null ? [] : [{ jid: person, read: row?.read === true }];
  });
}

import type { Call } from './bridge.ts';
import { fields, rows, string } from './conversation/message.ts';
import { isPerson } from './conversation/people.ts';

/** The newest chat a list would show: a person or a group, with more than notices. */
export async function newestChat(
  call: Call,
  account: string,
): Promise<string | null> {
  const chats = rows(
    await call(account, {
      command: 'chats',
      limit: 20,
      offset: 0,
      include: ['last-message'],
      archived: 'not-true',
    }),
  );
  const shown = chats.find(
    ({ jid, lastMessage }) =>
      fields(lastMessage) &&
      typeof jid === 'string' &&
      (isPerson(jid) || jid.endsWith('@g.us')),
  );
  return string(shown?.jid);
}

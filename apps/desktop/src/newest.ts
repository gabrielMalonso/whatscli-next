import type { Call } from './bridge.ts';
import { fields, rows, string } from './conversation/message.ts';

/** The newest chat a list would show: not status posts, nor chats with only notices. */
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
    ({ jid, lastMessage }) => fields(lastMessage) && jid !== 'status@broadcast',
  );
  return string(shown?.jid);
}

import { isLid, isPn } from '../conversation/address.ts';
import type { ChatRow } from './rows.ts';

/** What the conversation shows. `turn` changes when the same message is chosen again. */
export type Opened = {
  /** As in `Item`. */
  account?: string;
  jid: string;
  /** Every address of the person. The runtime can come to know another while the chat is open. */
  jids: readonly string[];
  title: string;
  messageId: string | null;
  turn: number;
};

/** Of every list, because two of them can open the same chat. */
let turns = 0;

/** Whether a chat is the open one, under any address of the person. */
export const isOpen = (
  { jids }: Pick<ChatRow, 'jids'>,
  opened: Pick<ChatRow, 'jids'> | null,
): boolean => !!opened && jids.some((jid) => opened.jids.includes(jid));

/** What a choice opens, with the row of its chat, if there is one. The same one stays as it is. */
export function opening(
  { jid, title }: { jid: string; title: string },
  messageId: string | null,
  jids: readonly string[],
  row: ChatRow | undefined,
  opened: Opened | null,
): Opened {
  if (opened && isOpen({ jids }, opened) && !opened.messageId && !messageId)
    return opened;
  // A message can be found under a LID that takes nothing yet: its chat goes by the number.
  const named = isLid(jid) && row && isPn(row.jid) ? row.jid : jid;
  return { jid: named, jids, title, messageId, turn: ++turns };
}

/** The open chat, with the addresses that the runtime says it has by now. */
export function settled(
  opened: Opened | null,
  jids: readonly string[],
): Opened | null {
  if (!opened || !jids.includes(opened.jid)) return opened;
  return jids.join() === opened.jids.join() ? opened : { ...opened, jids };
}

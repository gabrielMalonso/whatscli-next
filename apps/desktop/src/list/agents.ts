import type { People } from '../conversation/people.ts';
import type { Answers } from './answers.ts';
import type { ChatRow } from './rows.ts';

/**
 * The chats where the last message of the account was sent by an agent, newest first, without
 * the ones that are still to find out. `reads` are those of them to read next, as far as the
 * screen needs.
 */
export function byAgents(
  chats: readonly ChatRow[],
  people: People,
  answers: Answers,
  isAway: (chat: ChatRow) => boolean,
  /** How many chats the screen needs, and how many are read at once. */
  reach: number,
  atOnce: number,
) {
  const rows: ChatRow[] = [];
  const reads: ChatRow[] = [];
  let settled = people.agentsKnown;
  let unknown = false;
  for (const chat of settled ? chats : []) {
    const { jids, phone, conflict, last } = chat;
    // One sent to the number can be stored under the LID, in a row that names only that.
    const number = conflict ? null : phone?.replace(/\D/g, '');
    if (
      isAway(chat) ||
      (!people.agentsWroteTo([...jids, `${number}@s.whatsapp.net`]) &&
        !people.isAgent(last.id))
    )
      continue;
    const needs = answers.needs(chat, 'own');
    if (needs && rows.length < reach && reads.length < atOnce) reads.push(chat);
    const own = answers.lastOwn(chat);
    if (own === undefined) {
      if (needs) settled = false;
      else unknown = true;
    } else if (own !== null && people.isAgent(own)) rows.push(chat);
  }
  return { rows, reads, settled, unknown };
}

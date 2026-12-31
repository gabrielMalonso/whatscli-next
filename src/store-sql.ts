// SQL the store's listings share. Bound values only; never message content.

/** Joins `d`, the recorded deletion of message `m`; an own one has no participant. */
export const deletionJoin = `LEFT JOIN message_deletions d ON d.jid=m.jid AND d.id=m.id AND d.from_me=m.from_me
      AND d.participant=CASE WHEN m.from_me=1 THEN '' ELSE m.participant END`;

/** Leaves out of a listing each edit envelope `m` already applied to its message. */
export const notResolvedEdit = `NOT EXISTS (
        SELECT 1 FROM values_store v WHERE v.category='resolved-message-edit'
        AND v.id=json_array(m.jid,m.id,m.from_me,CASE WHEN m.from_me=1 THEN '' ELSE m.participant END)
        AND v.json='true'
      )`;

/** Whether a JID has a stored message that `lastMessage` would return. */
export const talkedSql = `SELECT 1 FROM messages m ${deletionJoin}
      WHERE m.jid=? AND last_message(COALESCE(d.audit_json,m.json))
        AND ${notResolvedEdit} LIMIT 1`;

/** One listing over both halves of a person: `?1` is one JID, `?2` the other or NULL. */
export const eitherHalf = (select: (jid: '?1' | '?2') => string): string =>
  `${select('?1')} UNION ALL ${select('?2')}`;

/** The newest stored message of a chat, or 0. */
export const newestSql = (jid: string): string =>
  `COALESCE((SELECT MAX(timestamp) FROM messages WHERE jid=${jid}),0)`;

/**
 * Whether a proven person goes by the LID: once that half has a row and a
 * stored message, unless only our own send established it, which leaves it no
 * send target. Also when the PN half has no row to show (`pnShown`).
 */
export const namedByLidSql = (
  lid: string,
  lidRow: string,
  pnShown: string,
): string =>
  `(${lidRow} IS NOT NULL AND (NOT (${pnShown}) OR (
    EXISTS (SELECT 1 FROM messages WHERE jid=${lid})
    AND NOT EXISTS (SELECT 1 FROM values_store WHERE category='chat-existence' AND id=${lid}))))`;

/** A PN row whose messages all predate the deletion of the person's LID chat. */
export const pnDeletedSql = (pn: string, lid: string): string =>
  `COALESCE((SELECT CAST(json AS INTEGER)>=${newestSql(pn)} FROM values_store
    WHERE category='chat-deleted-through' AND id=${lid}),0)`;

/** A place in the order of `messages()`: between two rows, or before every row of a second. */
export type Place = { timestamp: number; position: number };

/** What `next` and `before` give, to go on from there. No message ID begins with `@`. */
export const placeText = ({ timestamp, position }: Place): string =>
  `@${timestamp}.${position}`;

export function placeIn(text: string): Place | undefined {
  const place = /^@(\d{1,16})\.(\d{1,16})$/.exec(text);
  return place
    ? { timestamp: Number(place[1]), position: Number(place[2]) }
    : undefined;
}

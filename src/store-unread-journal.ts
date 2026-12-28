import type { StatementSync } from 'node:sqlite';

/** What an older build's journal says about reads and live messages. */
export function unreadJournal(statement: (sql: string) => StatementSync) {
  const all = (sql: string) => statement(sql).all();
  const reads = new Map<string, number>();
  const countEvents = new Set<string>();
  const read = (jid: unknown, at: unknown): void => {
    reads.set(
      String(jid),
      Math.max(Number(at ?? 0), reads.get(String(jid)) ?? 0),
    );
  };
  for (const row of all(
    `SELECT json_extract(c.value,'$.id') AS jid,
        MAX(CASE WHEN json_extract(c.value,'$.unreadCount')=0 THEN e.at END) AS at
      FROM events e,json_each(e.json) c
      WHERE e.kind IN ('chats.update','chats.upsert') AND (e.kind='chats.upsert'
        OR json_type(c.value,'$.unreadCount')='integer') GROUP BY 1`,
  )) {
    countEvents.add(String(row.jid));
    if (row.at !== null) read(row.jid, row.at);
  }
  for (const row of all(
    `SELECT json_extract(json,'$.jid') AS jid,MAX(json_extract(json,'$.at')) AS at
      FROM events WHERE kind='chat-read-effective' GROUP BY 1`,
  ))
    read(row.jid, row.at);
  // A message in the same buffer window is stored after the deletion.
  for (const row of all(
    `SELECT c.value AS jid,MAX(e.at) AS at FROM events e,json_each(e.json) c
      WHERE e.kind='chats.delete' GROUP BY 1`,
  ))
    read(row.jid, row.at);
  // The SDK's buffer can merge a zero into a later count; the action stays.
  for (const row of all(
    `SELECT json_extract(json,'$.jid') AS jid,MAX(json_extract(json,'$.timestamp')) AS at
      FROM events WHERE kind='app-state.chat-action'
        AND json_extract(json,'$.source')='sync'
        AND json_extract(json,'$.action.kind')='mark-read'
        AND json_extract(json,'$.action.read')=1 GROUP BY 1`,
  ))
    read(row.jid, row.at);
  return {
    reads,
    countEvents,
    /** Messages that arrived live; the others came from history. */
    live: new Set(
      all(
        `SELECT json_extract(k.value,'$.remoteJid')||' '||json_extract(k.value,'$.id') AS message
          FROM events e,json_each(e.json,'$.keys') k WHERE e.kind='messages.upsert'`,
      ).map((row) => String(row.message)),
    ),
    chunkAt: Number(
      all(
        `SELECT MAX(at) AS at FROM events
          WHERE kind='history-chunk' AND json_extract(json,'$.chats')>0`,
      )[0]?.at ?? 0,
    ),
  };
}

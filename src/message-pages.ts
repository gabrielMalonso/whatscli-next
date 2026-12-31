import type { WAMessage } from 'baileys';
import { daysOf, sinceSeconds } from './message-days.js';
import type { DatedCommand } from './message-days.js';
import type { Command } from './protocol.js';
import type { Store } from './store.js';
import { placeIn, placeText } from './store-sql.js';

type Views = (messages: WAMessage[]) => unknown[];

/** The answer of `messages`, in each of its forms. */
export function messagesAnswer(
  store: Store,
  command: Extract<Command, { command: 'messages' }>,
  views: Views,
): unknown {
  const { jid, limit, afterId: after } = command;
  if (command.has !== undefined || command.beforeId !== undefined) {
    const { messages, next } = store.messagesBefore(
      jid,
      command.beforeId ?? null,
      limit,
      command.has,
    );
    return {
      jid,
      messages: views(messages),
      truncated: next !== null,
      next,
      coverage: 'local',
    };
  }
  if (after === undefined)
    return views(store.messages(jid, limit, command.offset));
  const place = after === null ? undefined : placeIn(after);
  if (place) {
    const { messages, next } = store.dated.after(jid, place, limit);
    return {
      jid,
      after,
      afterStored: true,
      messages: views(messages),
      truncated: next !== null,
      next,
      coverage: 'local',
    };
  }
  const { messages, truncated, afterStored } = store.messagesAfter(
    jid,
    after,
    limit,
  );
  return {
    jid,
    after,
    afterStored,
    messages: views(messages),
    truncated,
    coverage: 'local',
  };
}

/** The answer of `messages --since` and `messages --days`. */
export function datedAnswer(
  store: Store,
  command: DatedCommand,
  views: Views,
): unknown {
  const { jid, timeZone } = command;
  // An undated message is stored with 0, and is of no day.
  const dated = (seconds: number) => Math.max(1, seconds);
  if (command.command === 'message-days') {
    const { month } = command;
    const days = daysOf(month, timeZone)
      .filter(({ from, until }) =>
        store.dated.has(jid, dated(from), dated(until)),
      )
      .map(({ day }) => day);
    return { jid, month, timeZone, days, coverage: 'local' };
  }
  const since = sinceSeconds(command.since, timeZone);
  const place = { timestamp: dated(since), position: 0 };
  const { messages, next } = store.dated.after(jid, place, command.limit);
  const before = placeText(place);
  const older = store.messagesBefore(jid, before, 1).messages.length > 0;
  return {
    jid,
    since: new Date(since * 1000).toISOString(),
    messages: views(messages),
    truncated: next !== null,
    next,
    before: older ? before : null,
    coverage: 'local',
  };
}

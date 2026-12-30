import { record as fields } from '../json.ts';
import { list, number, text as string } from '../list/rows.ts';
import { writable } from './address.ts';
import { mentionsIn } from './mentions.ts';
import { readMessages } from './message.ts';
import type { Message } from './message.ts';
import type { Draft, Outgoing } from './writing.ts';

/**
 * Keeps what an account has written, or nothing with null. With `now` it is on the disk when this
 * ends. It never rejects.
 */
export type Keep = (
  account: string,
  kept: object | null,
  now: boolean,
) => Promise<void>;

/** For how long after it was sent one that nobody confirmed still comes back, in seconds. */
const doubtful = 24 * 60 * 60;

/** Of the message being answered only what names it and what it says, as the runtime would. */
const answered = (quote: Message | null) =>
  quote && {
    jid: quote.jid,
    id: quote.id,
    fromMe: quote.fromMe,
    participant: quote.participant,
    timestamp: quote.timestamp,
    contentType: quote.contentType,
    text: quote.text,
    mentions: quote.mentions,
  };

/**
 * What of an account would be lost with the app, as it goes to its file. Files are not kept, and
 * what WhatsApp took is in the history. `asked` is of one that can have left.
 */
export function toKeep(
  drafts: ReadonlyMap<string, Draft>,
  outgoing: readonly Outgoing[],
  now: number,
  /** When each draft was left. */
  times: ReadonlyMap<string, number> = new Map(),
): object | null {
  const sending = outgoing.filter(
    ({ state, at }) =>
      state === 'waiting' ||
      state === 'sending' ||
      (state === 'uncertain' && at > now - doubtful),
  );
  if (!drafts.size && !sending.length) return null;
  return {
    drafts: Array.from(drafts, ([jid, draft]) => ({
      ...draft,
      jid,
      left: times.get(jid),
      quote: answered(draft.quote),
    })),
    sending: sending.map(
      ({
        key,
        jid,
        from,
        writtenFor,
        joined,
        text,
        mentions,
        quote,
        at,
        state,
      }) => ({
        key,
        jid,
        from,
        writtenFor,
        joined,
        text,
        mentions,
        quote: answered(quote),
        at,
        asked: state !== 'waiting',
      }),
    ),
  };
}

const chat = (value: unknown): string | null => {
  const jid = string(value);
  return jid !== null && writable(jid) ? jid : null;
};
function quoteOf(value: unknown): Message | null {
  const row = fields(value);
  const jid = chat(row?.jid);
  return row && jid && string(row.id) ? readMessages([row], jid)[0]! : null;
}
/** Only a message to a group mentions people. */
const mentionsOf = (jid: string | null, text: string, value: unknown) =>
  jid?.endsWith('@g.us') ? mentionsIn(text, value) : [];
const rowsOf = (value: unknown) =>
  list(value)
    .map(fields)
    .filter((row) => row !== null);

/** Reads it back. The file can be of another version or changed by hand, so nothing is believed. */
export function fromKept(value: unknown): {
  drafts: (readonly [jid: string, Draft, left: number | null])[];
  /** Waiting, or uncertain when it was asked for. */
  outgoing: Outgoing[];
} {
  const kept = fields(value);
  return {
    drafts: rowsOf(kept?.drafts).flatMap((row) => {
      const jid = chat(row.jid);
      const text = string(row.text) ?? '';
      const draft = {
        text,
        mentions: mentionsOf(jid, text, row.mentions),
        quote: quoteOf(row.quote),
        joined: row.joined === true,
        refused: row.refused === true,
      };
      return jid && (draft.text || draft.quote)
        ? [[jid, draft, number(row.left)] as const]
        : [];
    }),
    outgoing: rowsOf(kept?.sending).flatMap((row) => {
      const [jid, from] = [chat(row.jid), chat(row.from)];
      const [key, text] = [string(row.key), string(row.text)];
      if (!jid || !from || !key || !text) return [];
      return {
        key,
        jid,
        from,
        writtenFor: chat(row.writtenFor) ?? from,
        joined: row.joined === true,
        text,
        mentions: mentionsOf(jid, text, row.mentions),
        quote: quoteOf(row.quote),
        at: number(row.at) ?? 0,
        state: row.asked === false ? 'waiting' : 'uncertain',
        messageId: null,
      } as const;
    }),
  };
}

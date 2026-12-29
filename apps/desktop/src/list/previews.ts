/**
 * What a row says about the last message. `mediaKinds`, `kindOf`, `latestReaction` and the
 * wording come from the CLI's terminal interface (`apps/tui/src`, #119).
 */
import { deletedHere, kindOf, readMessages } from '../conversation/message.ts';
import { record } from '../json.ts';
import { mediaKinds } from './kinds.ts';
import type { MediaIcon } from './kinds.ts';
import { list, mentionsOf, number, strange, text } from './rows.ts';
import type { ChatRow } from './rows.ts';
import {
  eventText,
  firstName,
  oneLine,
  pinText,
  pinType,
  rich,
  withNames,
} from './text.ts';
import type { Span } from './text.ts';

/** Only what one line of the list shows: never the whole message. */
export type Brief = {
  id: string;
  fromMe: boolean;
  participant: string | null;
  timestamp: number | null;
  status: number | null;
  icon: MediaIcon | 'blocked' | null;
  text: string;
  mentions: readonly string[];
  /** Said by the app, not by the message. */
  note: boolean;
  /** It pins another message. False for an unpin, and when the runtime does not tell. */
  pins: boolean;
};
/** `target` is null when no loaded message proves what the reaction was for. */
export type Reaction = {
  fromMe: boolean;
  participant: string | null;
  emoji: string | null;
  target: Brief | null;
};
/** What was read of a chat's latest messages. */
export type Latest = {
  /** The chat's last message when it was read. `message` can be the one before it. */
  last: string | null;
  message: Brief | null;
  reaction: Reaction | null;
};

const kept = 300;

function readBrief(value: unknown): Brief {
  const row = record(value);
  const id = text(row?.id);
  if (!row || id === null) throw new Error(strange);
  const type = text(row.contentType);
  const kind = type === null ? undefined : mediaKinds[type];
  const card = record(list(record(row.contacts)?.cards)[0]);
  const file =
    kind &&
    (oneLine(
      text(record(row.media)?.fileName) ??
        text(card?.displayName) ??
        text(card?.name) ??
        '',
    ) ||
      kind[1]);
  const deleted = !!record(row.deletion)?.source;
  // 2 is CIPHERTEXT, the only system stub that stands for a person's message.
  const waiting =
    row.stubType === 2 || (!row.stubType && row.contentType === null);
  const said = deleted ? '' : oneLine((text(row.text) ?? '').slice(0, kept));
  return {
    id,
    fromMe: row.fromMe === true,
    participant: text(row.participant),
    timestamp: number(row.timestamp),
    status: number(row.status),
    icon: deleted ? 'blocked' : (kind?.[0] ?? null),
    text: deleted
      ? 'Mensagem apagada'
      : said || file || (waiting ? 'Aguardando esta mensagem' : 'Mensagem'),
    mentions: mentionsOf(row),
    note: deleted || (!said && !file),
    pins: record(row.pin)?.value === true,
  };
}

export const readFound = (value: unknown) => {
  const row = record(value);
  const jid = text(row?.jid);
  return jid === null
    ? null
    : { jid, brief: readBrief(value), text: text(row?.text) ?? '' };
};

type Mark = {
  fromMe: boolean;
  sender: string | null;
  timestamp: number | null;
};

/**
 * The reaction newer than the chat's last message. Its row names no emoji and no target, so
 * both come from the one loaded message that lists a reaction by the same person at the same
 * time. Anything ambiguous stays unknown.
 */
function latestReaction(
  rows: readonly Record<string, unknown>[],
  chat: ChatRow,
): Reaction | null {
  const mark = (row: Record<string, unknown>, sender: unknown): Mark => ({
    fromMe: row.fromMe === true,
    sender: text(sender),
    timestamp: number(row.timestamp),
  });
  const reactions = (some: readonly Record<string, unknown>[]) =>
    some
      .filter(
        ({ contentType }) =>
          contentType === 'reactionMessage' ||
          contentType === 'encReactionMessage',
      )
      .map((row) => mark(row, row.participant));
  const last = rows.findIndex(({ id }) => id === chat.last.id);
  const row = reactions(rows.slice(0, last < 0 ? undefined : last)).find(
    // One the runtime sent is no activity, and may not be accepted yet.
    ({ fromMe, timestamp }) =>
      !(fromMe && (timestamp ?? 0) > (chat.timestamp ?? Infinity)),
  );
  if (!row) return null;
  const same = (other: Mark) =>
    other.fromMe === row.fromMe &&
    (row.fromMe ||
      !chat.jid.endsWith('@g.us') ||
      (!!other.sender && other.sender === row.sender)) &&
    other.timestamp !== null &&
    row.timestamp !== null &&
    // One clock is the sender's and the other is the server's.
    Math.abs(other.timestamp - row.timestamp) <= 5;
  const found = rows.flatMap((target) =>
    list(target.reactions).flatMap((item) => {
      const reaction = record(item);
      return reaction && same(mark(reaction, reaction.sender))
        ? [{ emoji: text(reaction.emoji), target: readBrief(target) }]
        : [];
    }),
  );
  const certain =
    found.length === 1 && reactions(rows).filter(same).length === 1;
  return {
    fromMe: row.fromMe,
    participant: row.sender,
    ...(certain ? found[0]! : { emoji: null, target: null }),
  };
}

const isDeletedHere = (row: Record<string, unknown> | undefined): boolean =>
  record(row?.deletion)?.source === deletedHere;

/** Whether the conversation draws it as a message. */
const isShown = (row: Record<string, unknown>): boolean => {
  const kind = kindOf(readMessages([row], '')[0]!);
  return kind === 'normal' || kind === 'waiting';
};

/** Reads a chat's newest messages, newest first. */
export function readLatest(data: unknown, chat: ChatRow): Latest {
  if (!Array.isArray(data)) throw new Error(strange);
  const rows = data.flatMap((item): Record<string, unknown>[] => {
    const row = record(item);
    return row ? [row] : [];
  });
  const last = rows.findIndex(({ id }) => id === chat.last.id);
  // One deleted only for the account is not there, so the row shows the one before.
  const gone = isDeletedHere(rows[last]);
  const message = gone ? rows.slice(last).find(isShown) : rows[last];
  const reaction = latestReaction(rows, chat);
  return {
    last: chat.last.id,
    message: message ? readBrief(message) : null,
    // It can be one to the message that is gone.
    reaction: gone && !reaction?.target ? null : reaction,
  };
}

/** The text with its styles, and names for who it mentions. */
export const spansOf = (
  { text, mentions }: Brief,
  name: (jid: string) => string,
): Span[] =>
  rich(text).flatMap((span) =>
    withNames(span.text, mentions, name).map(({ text }) => ({
      ...span,
      text,
    })),
  );

/** A line of a row, ready to draw. */
export type Preview = {
  agent: boolean;
  /** The state of an own message, when there is one to show. */
  status: number | null;
  icon: Brief['icon'];
  /** Said by the app, not by the message. */
  note: boolean;
  text: Span[];
};

export function preview(
  chat: ChatRow,
  latest: Latest | undefined,
  personName: (jid: string) => string,
  isAgent: (id: string) => boolean,
): Preview {
  const group = chat.jid.endsWith('@g.us');
  const reaction = latest?.reaction;
  const line: Preview = {
    agent: false,
    status: null,
    icon: null,
    note: false,
    text: [],
  };
  if (reaction) {
    const { fromMe, participant, emoji, target } = reaction;
    const who = fromMe
      ? 'Você '
      : participant
        ? `${firstName(personName(participant))} `
        : group || !chat.named
          ? ''
          : `${firstName(chat.title)} `;
    const say = (said: string) =>
      who ? who + said : said[0]!.toUpperCase() + said.slice(1);
    // Without its target it can also be a removed reaction.
    line.text = target
      ? [
          {
            text: say(`reagiu ${emoji ? `com ${oneLine(emoji)} ` : ''}a: "`),
          },
          ...spansOf(target, personName),
          { text: '"' },
        ]
      : [{ text: say('atualizou uma reação') }];
    return line;
  }
  const message = latest?.last === chat.last.id ? latest.message : null;
  if (chat.last.contentType === pinType) {
    // Until it is read, it can also be an unpin, which an older runtime lists too.
    if (!message) return line;
    const { fromMe, participant, pins } = message;
    const name = participant
      ? personName(participant)
      : group
        ? 'Alguém'
        : chat.title;
    line.text = [{ text: pins ? pinText(fromMe ? null : name) : eventText }];
    return line;
  }
  const last = message ?? chat.last;
  if (last.fromMe) {
    line.agent = isAgent(last.id);
    line.status = message?.status ?? null;
  }
  if (!message) {
    // Until it is read, only the kind is known.
    const type = chat.last.contentType;
    const kind = type && mediaKinds[type];
    if (kind) {
      line.icon = kind[0];
      line.text = [{ text: kind[1] }];
    }
    return line;
  }
  const author =
    group && !last.fromMe && message.participant
      ? [{ text: `${firstName(personName(message.participant))}: ` }]
      : [];
  line.icon = message.icon;
  line.note = message.note;
  line.text = [...author, ...spansOf(message, personName)];
  return line;
}

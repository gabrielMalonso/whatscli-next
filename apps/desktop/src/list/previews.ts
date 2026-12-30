/**
 * What a row says about the last message. `latestReaction` and the wording come from the
 * CLI's terminal interface (`apps/tui/src`, #119).
 */
import {
  deletedHere,
  isOnce,
  kindOf,
  onceNotice,
  readMessages,
} from '../conversation/message.ts';
import { record } from '../json.ts';
import { mediaKinds } from './kinds.ts';
import type { MediaIcon } from './kinds.ts';
import { list, mentionsOf, number, strange, text } from './rows.ts';
import type { ChatRow } from './rows.ts';
import {
  firstName,
  noticeText,
  oneLine,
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
type Reaction = {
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
  /** The files that a person sent since the last own message. */
  files: Files | null;
};
/** `more` when there can be others from before what was read. */
export type Files = {
  counts: Partial<Record<FileIcon, number>>;
  more: boolean;
};
type FileIcon = Extract<MediaIcon, 'image' | 'video' | 'audio' | 'file'>;
/** Of each type that counts: a sticker is no photo. */
const fileTypes: Record<string, FileIcon> = {
  imageMessage: 'image',
  videoMessage: 'video',
  ptvMessage: 'video',
  audioMessage: 'audio',
  documentMessage: 'file',
};

/** Messages read of each chat. */
export const latestRead = 20;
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
  const once = isOnce(row);
  // 2 is CIPHERTEXT, the only system stub that stands for a person's message.
  const waiting =
    row.stubType === 2 || (!row.stubType && row.contentType === null);
  const said =
    deleted || once ? '' : oneLine((text(row.text) ?? '').slice(0, kept));
  return {
    id,
    fromMe: row.fromMe === true,
    participant: text(row.participant),
    timestamp: number(row.timestamp),
    // As in WhatsApp, a deleted one has no ticks.
    status: deleted ? null : number(row.status),
    icon: deleted ? 'blocked' : (kind?.[0] ?? null),
    text: deleted
      ? 'Mensagem apagada'
      : once
        ? onceNotice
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
    : {
        jid,
        brief: readBrief(value),
        text: isOnce(row!) ? '' : (text(row?.text) ?? ''),
      };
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

const isGroup = ({ jid }: ChatRow): boolean => jid.endsWith('@g.us');
const isDeletedHere = (row: Record<string, unknown> | undefined): boolean =>
  record(row?.deletion)?.source === deletedHere;

/** Whether the conversation draws it as a message. */
const isShown = (row: Record<string, unknown>): boolean => {
  const kind = kindOf(readMessages([row], '')[0]!);
  return kind === 'normal' || kind === 'waiting';
};

/** Only in a direct chat: in a group, which many only read, most rows would have some. */
function filesOf(
  rows: readonly Record<string, unknown>[],
  chat: ChatRow,
  /** What the row says anyway. */
  shown: Brief | null,
): Files | null {
  if (isGroup(chat)) return null;
  const messages = rows.filter(isShown);
  const own = messages.findIndex(({ fromMe }) => fromMe === true);
  const counts: Files['counts'] = {};
  const since = messages.slice(0, own < 0 ? undefined : own);
  const found = since.filter((row) => {
    const type = text(row.contentType);
    const icon = type === null ? undefined : fileTypes[type];
    if (!icon || record(row.deletion)?.source) return false;
    counts[icon] = (counts[icon] ?? 0) + 1;
    return true;
  });
  if (!found.length || (found.length === 1 && found[0]!.id === shown?.id))
    return null;
  return { counts, more: own < 0 && rows.length >= latestRead };
}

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
  const brief = message ? readBrief(message) : null;
  // It can be one to the message that is gone.
  const known = gone && !reaction?.target ? null : reaction;
  return {
    last: chat.last.id,
    message: brief,
    reaction: known,
    files: filesOf(rows, chat, known ? null : brief),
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
  files: Files | null;
};

/** The last message as the list of chats has it: without who wrote it, or its ticks. */
function listed({ last }: ChatRow): Brief | null {
  if (
    !last.said ||
    // One without a type is unknown, a pin can be an unpin, and one deleted only here is not shown.
    (last.contentType === null &&
      !record(last.said.deletion)?.source &&
      !isOnce(last.said)) ||
    last.contentType === pinType ||
    isDeletedHere(last.said)
  )
    return null;
  return readBrief(last.said);
}

export function preview(
  chat: ChatRow,
  latest: Latest | undefined,
  personName: (jid: string) => string,
  isAgent: (id: string) => boolean,
): Preview {
  const group = isGroup(chat);
  const reaction = latest?.reaction;
  const line: Preview = {
    agent: false,
    status: null,
    icon: null,
    note: false,
    text: [],
    files: latest?.files ?? null,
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
  const message = latest?.last === chat.last.id ? latest.message : listed(chat);
  if (chat.last.contentType === pinType) {
    // Until it is read, it can also be an unpin, which an older runtime lists too.
    if (!message) return line;
    const title = group ? null : chat.title;
    line.text = [{ text: noticeText(message, title, personName) }];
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

/** What a row says, for its height: how many icons come first, and the words after them. */
export type Saying = { icons: number; text: readonly Span[] };
/** More than fits in one line, and no more than the list of chats has of a text. */
const enough = 140;
/**
 * The start of `preview`, with a name of the usual length for each person. A name is read later
 * than the message, or changes, and the list must not move for it.
 */
export function saying(
  chat: ChatRow,
  latest: Latest | undefined,
): Saying | null {
  const line = preview(
    chat,
    latest,
    () => 'Francisco de Tal',
    () => false,
  );
  if (!line.text.length) return null;
  const message = latest?.last === chat.last.id ? latest.message : null;
  // The list of chats does not say who wrote it.
  const author =
    !message && !latest?.reaction && !chat.last.fromMe && isGroup(chat)
      ? [{ text: 'Francisco: ' }]
      : [];
  const tick = chat.last.fromMe && !latest?.reaction;
  let left = enough;
  const start = [...author, ...line.text].flatMap((span) => {
    const text = span.text.slice(0, left);
    left -= text.length;
    return text ? [{ ...span, text }] : [];
  });
  return {
    icons: (line.icon ? 1 : 0) + (tick ? 1 : 0),
    text: start,
  };
}
export const sameSaying = (one: Saying | null, other: Saying | null): boolean =>
  one?.icons === other?.icons &&
  one?.text.length === other?.text.length &&
  (one?.text ?? []).every(
    ({ text, style }, index) =>
      other!.text[index]!.text === text && other!.text[index]!.style === style,
  );

import type { SentText } from '../bridge.ts';
import { record as fields } from '../json.ts';
import { list, number, text as string } from '../list/rows.ts';
import { everyone, everyoneName, oneLine, plainSearch } from '../list/text.ts';
import { isLid, isPn } from './address.ts';
import type { Group } from '../panel/group.ts';

/** Someone chosen to be mentioned, at one place of a text. */
export type Mention = {
  readonly at: number;
  /** As the text has it, with its `@`. */
  readonly said: string;
  /** The address by which the group names them, or `everyone`. */
  readonly jid: string;
};
/** What the person writes: with names, which only `mentions` ties to someone. */
export type Words = {
  readonly text: string;
  readonly mentions: readonly Mention[];
};
export const silent: Words = { text: '', mentions: [] };

const end = ({ at, said }: Mention): number => at + said.length;
const moved = (by: number) => (mention: Mention) => ({
  ...mention,
  at: mention.at + by,
});
/**
 * Whether the name is still whole there. "@Anas" does not mention "Ana". WhatsApp does not find
 * everyone in `@all_` either, as at the end of an italic.
 */
const stands =
  (text: string) =>
  (mention: Mention): boolean =>
    text.startsWith(mention.said, mention.at) &&
    !(mention.jid === everyone ? /^[\p{L}\p{N}_]/u : /^[\p{L}\p{N}]/u).test(
      text.slice(end(mention)),
    );

const together = (one: string, other: string): number => {
  let same = 0;
  while (same < one.length && one[same] === other[same]) same++;
  return same;
};
const togetherAtEnd = (one: string, other: string): number => {
  let same = 0;
  while (same < one.length && one.at(-1 - same) === other.at(-1 - same)) same++;
  return same;
};

/**
 * Who is still mentioned once the text changed: each one that the change did not touch, where it is
 * now. `caret` is where the change ended, and tells which of two equal names was taken out. Without
 * it, those that could be either are plain text from then on.
 */
export function afterChange(
  { text: before, mentions }: Words,
  text: string,
  caret: number | null,
): readonly Mention[] {
  if (!mentions.length) return mentions;
  const shorter = Math.min(before.length, text.length);
  let left = Math.min(together(before, text), shorter);
  let right = Math.min(togetherAtEnd(before, text), shorter);
  const after = caret === null ? null : text.length - caret;
  if (after !== null && after <= right) {
    right = after;
    left = Math.min(left, shorter - right);
  } else if (left + right > shorter)
    [left, right] = [shorter - right, shorter - left];
  const by = text.length - before.length;
  return mentions
    .flatMap((mention) => {
      if (end(mention) <= left) return [mention];
      return mention.at >= before.length - right ? [moved(by)(mention)] : [];
    })
    .filter(stands(text));
}

/** With one more, if the text has it there. */
export const withMention = (
  { text, mentions }: Words,
  one: Mention,
): Words => ({
  text,
  mentions: stands(text)(one) ? [...mentions, one] : mentions,
});

export function trimmed({ text, mentions }: Words): Words {
  const by = text.trimStart().length - text.length;
  return { text: text.trim(), mentions: mentions.map(moved(by)) };
}

const isExact = /^\d+@(s\.whatsapp\.net|lid)$/;
/**
 * Those that a text kept in a file still has, each only when it is whole: in its place, apart from
 * the others and with an exact address. Any other is plain text.
 */
export function mentionsIn(text: string, kept: unknown): readonly Mention[] {
  const found: Mention[] = [];
  for (const row of list(kept).map(fields)) {
    const [at, said, jid] = [
      number(row?.at),
      string(row?.said),
      string(row?.jid),
    ];
    if (at === null || !Number.isInteger(at) || at < 0) continue;
    if (!said || !/^@./su.test(said)) continue;
    if (!jid) continue;
    if (jid === everyone ? said !== `@${everyoneName}` : !isExact.test(jid))
      continue;
    const one = { at, said, jid };
    const isApart = found.every(
      (other) => end(other) <= at || end(one) <= other.at,
    );
    if (isApart && stands(text)(one)) found.push(one);
  }
  return found;
}

/** The first, and the second in the line below it. */
export const joined = (first: Words, second: Words): Words =>
  second.text
    ? {
        text: `${first.text}\n${second.text}`,
        mentions: [
          ...first.mentions,
          ...second.mentions.map(moved(first.text.length + 1)),
        ],
      }
    : { text: first.text, mentions: first.mentions };

/** The mention that ends at the caret, which one Backspace takes out whole. */
export const endingAt = (
  mentions: readonly Mention[],
  caret: number,
): [from: number, to: number] | null => {
  const found = mentions.find((mention) => end(mention) === caret);
  return found ? [found.at, caret] : null;
};

/** The text in parts, for the box to paint those that mention someone. */
export function parts({
  text,
  mentions,
}: Words): { text: string; mention: boolean }[] {
  const found: { text: string; mention: boolean }[] = [];
  let at = 0;
  for (const mention of mentions.toSorted((a, b) => a.at - b.at)) {
    found.push({ text: text.slice(at, mention.at), mention: false });
    found.push({ text: mention.said, mention: true });
    at = end(mention);
  }
  return [...found, { text: text.slice(at), mention: false }];
}

const digits = (jid: string): string => jid.slice(0, jid.indexOf('@'));

/** As WhatsApp writes it: each name is the digits of its address, and `mentions` says whose. */
export function asSent(words: Words): { text: string; mentions: string[] } {
  let text = '';
  let at = 0;
  const { mentions } = words;
  for (const mention of mentions.toSorted((a, b) => a.at - b.at)) {
    text += `${words.text.slice(at, mention.at)}@${digits(mention.jid)}`;
    at = end(mention);
  }
  return {
    text: text + words.text.slice(at),
    mentions: [...new Set(mentions.map(({ jid }) => jid))],
  };
}
/** A text as the runtime takes it. With someone in it, an older one refuses it. */
export function asAsked(words: Words): SentText {
  if (!words.mentions.length) return words.text;
  const { text, mentions } = asSent(words);
  const people = mentions.filter((jid) => jid !== everyone);
  return {
    text,
    ...(people.length ? { mentions: people } : {}),
    ...(people.length < mentions.length ? { mentionsEveryone: true } : {}),
  };
}

/**
 * A stored text as a person writes it, with a name for each one it mentions. Digits that could be
 * two people, or that go on in a word, stay as they are.
 */
export function asWritten(
  text: string,
  jids: readonly string[],
  name: (jid: string) => string,
): Words {
  const people = new Map<string, string | null>();
  for (const jid of new Set(jids))
    people.set(digits(jid), people.has(digits(jid)) ? null : jid);
  const mentions: Mention[] = [];
  let shown = '';
  let at = 0;
  for (const match of text.matchAll(/@(\d+)(?![\p{L}\p{N}])/gu)) {
    const jid = people.get(match[1]!);
    const said = jid && oneLine(name(jid));
    if (!said) continue;
    shown += text.slice(at, match.index);
    mentions.push({ at: shown.length, said: `@${said}`, jid });
    shown += `@${said}`;
    at = match.index + match[0].length;
  }
  return { text: shown + text.slice(at), mentions };
}

/**
 * What an edit asks for. The runtime itself goes on with whom the message mentions already, as an
 * older one does too, so they are named only beside someone new.
 */
export function asEdited(words: Words, before: readonly string[]): SentText {
  const { text, mentions } = asSent(words);
  if (mentions.every((jid) => before.includes(jid))) return text;
  const kept = before.filter(
    (jid) =>
      (isPn(jid) || isLid(jid)) &&
      new RegExp(`@${digits(jid)}(?!\\d)`).test(text),
  );
  return { text, mentions: [...new Set([...kept, ...mentions])] };
}

/** Someone of the group that a message can mention. */
export type Mentionable = {
  readonly jid: string;
  /** Their name, or the number of who has none. */
  readonly name: string;
  /** What tells them from another one, when the name does not. */
  readonly detail: string | null;
};

/** From this many people on, only administrators mention everyone, as in WhatsApp Web. */
const largeGroup = 33;

/** Everyone in a group, with how many people that notifies, or null when the account cannot. */
export function wholeGroup(group: Group | null): Mentionable | null {
  if (!group?.members || group.announcements) return null;
  // Not known to be one is not to be one.
  const isAdmin = group.members.some(({ self, admin }) => self && admin);
  const others = group.count - 1;
  if (others < 1 || (group.count >= largeGroup && !isAdmin)) return null;
  const detail = others === 1 ? 'avisa 1 pessoa' : `avisa ${others} pessoas`;
  return { jid: everyone, name: everyoneName, detail };
}

const { compare } = new Intl.Collator('pt-BR', { numeric: true });
/** The "~" of a name that the account did not save. */
const isOwnName = (name: string): boolean => name.startsWith('~');
const plainName = (name: string): string => plainSearch(name.replace(/^~/, ''));

/**
 * Who a message to a group can mention, in the order of WhatsApp Web: the names that the account
 * saved, then those that people gave themselves, then the numbers. Never the account, nor someone
 * with no name and no number, whom nobody could tell from another.
 */
export function mentionable(group: Group | null): readonly Mentionable[] {
  if (!group?.members || group.announcements) return [];
  const people = group.members.flatMap(({ jid, name, phone, self }) =>
    jid && !self && (name ?? phone)
      ? [{ jid, name: oneLine((name ?? phone)!), phone, named: name !== null }]
      : [],
  );
  const times = new Map<string, number>();
  for (const { name } of people)
    times.set(plainName(name), (times.get(plainName(name)) ?? 0) + 1);
  const order = ({ name, named }: (typeof people)[number]) =>
    !named ? 2 : isOwnName(name) ? 1 : 0;
  return people
    .sort(
      (a, b) =>
        order(a) - order(b) || compare(plainName(a.name), plainName(b.name)),
    )
    .map(({ jid, name, phone, named }) => {
      const shared = times.get(plainName(name))! > 1;
      return {
        jid,
        name,
        detail:
          named && (shared || isOwnName(name))
            ? (phone ?? (shared ? 'Número desconhecido' : null))
            : null,
      };
    });
}

const most = 15;

/** Those with a word that begins so, without regard to accents. A number, only of who has no name. */
export function findPeople(
  people: readonly Mentionable[],
  query: string,
): readonly Mentionable[] {
  const wanted = plainName(query);
  const number = /^\+?\d+$/.test(query) && query.replace('+', '');
  const found = people.filter(({ name }) => {
    const plain = plainName(name);
    for (let at = -1; (at = plain.indexOf(wanted, at + 1)) >= 0;)
      if (!/[\p{L}\p{N}]$/u.test(plain.slice(0, at))) return true;
    return (
      !!number &&
      name.startsWith('+') &&
      name.replace(/\D/g, '').startsWith(number)
    );
  });
  return found.slice(0, most);
}

/**
 * What the list shows for some letters, and which one is chosen as it opens. Everyone is the first,
 * to be in sight, under the name that they have here or the one of WhatsApp Web. But nobody notifies
 * a whole group by an Enter meant for a person.
 */
export function offered(
  people: readonly Mentionable[],
  whole: Mentionable | null,
  query: string,
): { found: readonly Mentionable[]; first: number } {
  const found = findPeople(people, query);
  const wanted = plainName(query);
  const isWhole = [everyoneName, 'all'].some((name) => name.startsWith(wanted));
  return whole && isWhole
    ? { found: [whole, ...found], first: found.length ? 1 : 0 }
    : { found, first: 0 };
}

/** The `@` before the caret and the letters after it, when they can still be someone's name. */
export function typedAt(
  { text, mentions }: Words,
  caret: number,
): { from: number; query: string } | null {
  const [found, query] =
    /(?<![\p{L}\p{N}_])@([^\s@()[\]{}<>]*)$/u.exec(text.slice(0, caret)) ?? [];
  if (found === undefined || /^[\p{L}\p{N}]/u.test(text.slice(caret)))
    return null;
  const from = caret - found.length;
  // What was chosen is there already.
  return mentions.some((mention) => mention.at <= from && from < end(mention))
    ? null
    : { from, query: query! };
}

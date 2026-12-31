/**
 * Text rules of the list. `plainSearch`, `excerpt`, `formatPhone`, `labelName`, `initials`,
 * `rich` and the day labels come from the CLI's terminal interface (`apps/tui/src`, #119),
 * so both say the same thing.
 */
import { isPn, whatsApp } from '../conversation/address.ts';

const segments = new Intl.Segmenter('pt-BR');
export const graphemes = (text: string): string[] =>
  Array.from(segments.segment(text), ({ segment }) => segment);

/** Without control and invisible characters, except line breaks and emoji joiners. */
export const safeText = (value: string): string =>
  value
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '  ')
    .replace(
      // The flags of England, Scotland and Wales are a black one with invisible letters after it.
      /\u{1f3f4}[\u{e0061}-\u{e007a}]{5}\u{e007f}|[\p{Cc}\p{Cf}]/gu,
      (found) =>
        found === '\n' || found === '\u200d' || found.length > 2 ? found : '',
    );

/** On one line, without the spaces nobody sees. */
export const oneLine = (value: string): string =>
  safeText(value).replace(/\s+/g, ' ').trim();

/** Names are found without their accents and case. */
export const plainSearch = (value: string): string =>
  value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export type Excerpt = { before: string; match: string; after: string };
/** Text kept on each side of a match: more than the list shows. */
const around = 160;
/** What is shown before a match, so the match stays in view. */
const lead = 18;

/**
 * Where the runtime's search, which compares NFKC lowercase text, matched.
 * Null when that place cannot be mapped back to the text as shown.
 */
export function excerpt(text: string, query: string): Excerpt | null {
  const plain = (value: string) => value.normalize('NFKC').toLowerCase();
  const safe = safeText(text);
  const wanted = plain(query);
  const from = plain(safe).indexOf(wanted);
  if (from < 0) return null;
  const to = from + wanted.length;
  let before = '';
  let match = '';
  let after = '';
  let at = 0;
  for (const grapheme of graphemes(safe)) {
    const end = at + plain(grapheme).length;
    if (end <= from) before += grapheme;
    else if (at < to) match += grapheme;
    else after += grapheme;
    at = end;
    if (after.length > around) break;
  }
  if (!plain(match).includes(wanted)) return null;
  const line = (value: string) => value.replace(/\s+/g, ' ');
  const start = graphemes(line(before).trimStart());
  return {
    before:
      start.length > lead
        ? `…${start.slice(-lead).join('').trimStart()}`
        : start.join(''),
    match: line(match),
    after: line(after).trimEnd(),
  };
}

export type Named = { text: string; mention: boolean };

/**
 * Stands among those that a message mentions for everyone in its group, whom WhatsApp marks apart
 * from any address. The text has it as `@all`, as it has the digits of an address.
 */
export const everyone = 'all@everyone';
/** As the person reads and writes it. */
export const everyoneName = 'todos';

/**
 * The text apart from who it mentions, each with a name in place of the number or LID that
 * the message carries. Only the message says who it mentions: other numbers stay as written.
 */
export function withNames(
  text: string,
  mentions: readonly string[],
  name: (jid: string) => string,
): Named[] {
  const people = new Map<string, string>();
  for (const jid of mentions) {
    const user = /^(\d+)@/.exec(jid)?.[1];
    if (jid === everyone) people.set('all', everyoneName);
    if (!user) continue;
    const other = people.get(user);
    // Two addresses are written the same: nothing tells which one it is.
    people.set(
      user,
      other === undefined || other === name(jid) ? name(jid) : unnamedPerson,
    );
  }
  if (!people.size) return [{ text, mention: false }];
  const parts: Named[] = [];
  let at = 0;
  for (const match of text.matchAll(/@(\d+|all\b)/g)) {
    const known = people.get(match[1]!);
    if (known === undefined) continue;
    if (match.index > at)
      parts.push({ text: text.slice(at, match.index), mention: false });
    parts.push({ text: `@${known}`, mention: true });
    at = match.index + match[0].length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), mention: false });
  return parts;
}

/** The same as one text, for what cannot tell them apart. */
export const saidWithNames = (
  text: string,
  ...who: [mentions: readonly string[], name: (jid: string) => string]
): string =>
  // An invisible character inside a number would hide who it is.
  withNames(safeText(text), ...who)
    .map(({ text }) => text)
    .join('');

/** Grouped as WhatsApp writes it, for display only: identifiers keep their digits. */
export const formatPhone = (phone: string): string =>
  phone
    .replace(/^\+55(\d\d)(\d{4,5})(\d{4})$/, '+55 $1 $2-$3')
    .replace(/^\+1(\d{3})(\d{3})(\d{4})$/, '+1 $1 $2-$3');

/** A number only from a phone-number address, never from a LID. */
export function addressPhone(jid: string): string | null {
  const [user] = jid.split('@');
  return isPn(jid) && /^\d+$/.test(user!) ? formatPhone(`+${user}`) : null;
}

const unnamedPerson = 'Contato sem nome';
/** Instead of an identifier, which means nothing to a person. */
export const unnamed = (jid: string): string =>
  jid.endsWith('@g.us') ? 'Grupo sem nome' : unnamedPerson;

export type Label = { field: string; value: string; jid: string };

/** What one field says. In a conflict, only of that exact identity. */
export function labelOf(
  labels: readonly Label[],
  field: string,
  jid: string,
  conflict: boolean,
): string | undefined {
  const found = labels.find(
    (label) =>
      label.field === field &&
      oneLine(label.value) &&
      (!conflict || label.jid === jid),
  );
  return found && oneLine(found.value);
}

/** The account's saved name wins; a name people gave themselves is marked "~" as in WhatsApp. */
export function labelName(
  labels: readonly Label[],
  jid: string,
  conflict: boolean,
  title: string | null = null,
): string | null {
  const value = (field: string) => labelOf(labels, field, jid, conflict);
  const notify = value('notify');
  return (
    value('name') ??
    (oneLine(title ?? '') || undefined) ??
    value('verifiedName') ??
    (notify ? `~${notify}` : jid === whatsApp ? 'WhatsApp' : null)
  );
}

export const firstName = (name: string): string =>
  name.startsWith('+') || name === unnamedPerson ? name : name.split(' ')[0]!;

/** The content of the notice that someone pinned a message of the chat, or unpinned one. */
export const pinType = 'pinInChatMessage';
/**
 * What a notice of the chat says. The app tells only who pinned a message, and only when `pins`
 * proves it. `title` is the other person of a direct chat, or null in a group.
 */
export function noticeText(
  notice:
    | { fromMe: boolean; participant: string | null; pins: boolean | null }
    | undefined,
  title: string | null,
  name: (jid: string) => string,
): string {
  if (!notice?.pins) return 'Atualização da conversa';
  const { fromMe, participant } = notice;
  const who = fromMe
    ? 'Você'
    : (title ?? (participant ? name(participant) : 'Alguém'));
  return `${who} fixou uma mensagem.`;
}

/** Empty when the title has no word to take them from, such as a number. */
export function initials(title: string): string {
  const words = title
    .normalize('NFC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => /^\p{L}/u.test(word));
  const first = (word: string | undefined) => (word ? [...word][0]! : '');
  return (
    first(words[0]) + (words.length > 1 ? first(words.at(-1)) : '')
  ).toUpperCase();
}

/** Which of the theme's colors a chat without a photo gets. */
const people = 7;
export function hue(jid: string): number {
  let hash = 0;
  for (const character of jid) hash = (hash * 31 + character.charCodeAt(0)) | 0;
  return Math.abs(hash) % people;
}

export const dayNumber = (date: Date): number =>
  Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;

/** How many midnights ago it was. */
export const daysSince = (timestamp: number, now: Date): number =>
  dayNumber(now) - dayNumber(new Date(timestamp * 1000));

/** The time today, then the day, as WhatsApp Web's list does. */
export function listTime(timestamp: number | null, now: Date): string {
  if (!timestamp) return '';
  const date = new Date(timestamp * 1000);
  const days = daysSince(timestamp, now);
  if (days === 0)
    return date.toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    });
  if (days === 1) return 'Ontem';
  if (days > 1 && days < 7)
    return date.toLocaleDateString('pt-BR', { weekday: 'long' });
  return date.toLocaleDateString('pt-BR');
}

/** How long someone waits, short and in words. */
export function waited(seconds: number): [short: string, words: string] {
  const minutes = Math.max(1, Math.floor(seconds / 60));
  const [count, short, one, many] =
    minutes < 60
      ? ([minutes, 'min', 'minuto', 'minutos'] as const)
      : minutes < 24 * 60
        ? ([Math.floor(minutes / 60), 'h', 'hora', 'horas'] as const)
        : ([Math.floor(minutes / 1440), 'd', 'dia', 'dias'] as const);
  return [
    `${count} ${short}`,
    `Esperando há ${count} ${count > 1 ? many : one}`,
  ];
}

export type Span = { text: string; style?: 'bold' | 'italic' | 'strike' };

/** *bold*, _italic_ and ~strike~, as WhatsApp shows them. */
export function rich(text: string): Span[] {
  const spans: Span[] = [];
  const pattern =
    /https?:\/\/\S+|(?<![\p{L}\p{N}])([*_~])(?=\S)([^\n]*?\S)\1(?![\p{L}\p{N}])/gu;
  const styles = { '*': 'bold', _: 'italic', '~': 'strike' } as const;
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    const [whole, mark, inner] = match;
    // A link keeps its text, whatever marks it has.
    if (!mark) continue;
    if (match.index > at) spans.push({ text: text.slice(at, match.index) });
    spans.push({ text: inner!, style: styles[mark as keyof typeof styles] });
    at = match.index + whole.length;
  }
  if (at < text.length) spans.push({ text: text.slice(at) });
  return spans;
}

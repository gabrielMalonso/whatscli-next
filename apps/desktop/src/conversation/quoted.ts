import { oneLine } from '../list/text.ts';
import { duration } from '../media/look.ts';
import { mediaKind } from './message.ts';
import type { Message, Quote } from './message.ts';

/**
 * What a quote shows: its text, or what kind of message it is. The runtime tells only these two;
 * the rest comes from the quoted message itself, when it is loaded.
 */
export function quotedOf(
  { deleted, text, contentType }: Quote,
  original: Message | null,
) {
  if (deleted)
    return {
      icon: null,
      text: null,
      line: 'Mensagem apagada',
      thumbnail: null,
    };
  const [icon, kind] = mediaKind(contentType) ?? [null, null];
  // Whoever sends chooses the ID, so another message can have it.
  const known =
    original?.contentType === contentType && !original.deletion
      ? original
      : null;
  const { seconds, fileName, thumbnail, viewOnce, animated } =
    known?.media ?? {};
  const timed = icon === 'audio' || icon === 'video';
  const said =
    (icon === 'file' && oneLine(fileName ?? '')) ||
    (icon === 'person' && names(known?.cards ?? [])) ||
    (icon === 'video' && animated && 'GIF') ||
    (timed && seconds && kind && `${duration(seconds)} ${kind}`) ||
    kind;
  return {
    icon,
    /** With its marks. A name or kind has none. What is to be seen once shows no caption. */
    text: viewOnce ? null : text,
    line: said ?? 'Mensagem indisponível',
    thumbnail: (!viewOnce && thumbnail) || null,
  };
}

/** The loaded messages by ID, without those whose ID is of more than one. */
export function originals(messages: readonly Message[]) {
  const found = new Map<string | null, Message | null>();
  for (const message of messages)
    found.set(message.id, found.has(message.id) ? null : message);
  return found;
}

/** Why the runtime refused an answer, when it names no reason: it does not for the quote. */
export const unquotable = ({ text }: Message) =>
  text
    ? 'esta mensagem não pode ser citada'
    : 'esta mensagem não pode ser citada: ela pode ter sido apagada, ou o runtime desta conta é antigo e só cita texto';

function names(cards: readonly string[]): string {
  const [first, ...others] = cards;
  if (!first) return '';
  return others.length
    ? `${oneLine(first)} e mais ${others.length}`
    : oneLine(first);
}

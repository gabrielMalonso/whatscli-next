import { getContentType, normalizeMessageContent } from 'baileys';
import type { proto } from 'baileys';
import { isViewOnce, messageText } from './output.js';
import type { MessageHas } from './protocol.js';

/**
 * The rows of `messages` and `message_text` that can have it, for the partial
 * indexes of store-schema.ts. A query must repeat the exact expression to use one.
 */
export const HAS_FILE = (json: string): string => `instr(${json},'"mediaKey"')`;
export const HAS_LINK = (text: string): string =>
  `(instr(${text},'http://') OR instr(${text},'https://'))`;

const kinds: Record<'media' | 'documents', ReadonlySet<string | undefined>> = {
  // A GIF is a video. Stickers and audio are neither.
  media: new Set(['imageMessage', 'videoMessage', 'ptvMessage']),
  documents: new Set(['documentMessage']),
};

/** An `http` or `https` address, with more than punctuation after it, as the desktop app reads one. Marks around it, also of code, change nothing here. */
const link = /(?<![\p{L}\p{N}])https?:\/\/\S*[^\s.,;:!?)\]}'"`>”’»…]/iu;

/** Whether this content has it. The indexes only narrow the search down to it. */
export function hasContent(
  content: proto.IMessage | null | undefined,
  has: MessageHas,
): boolean {
  const normal = normalizeMessageContent(content);
  if (has === 'links') return link.test(messageText(normal) ?? '');
  return kinds[has].has(getContentType(normal)) && !isViewOnce(content);
}

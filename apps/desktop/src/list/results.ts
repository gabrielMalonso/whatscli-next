import { readFound } from './previews.ts';
import type { Brief } from './previews.ts';
import { strange } from './rows.ts';
import { firstName } from './text.ts';
import type { People } from '../conversation/people.ts';

/**
 * A message the runtime found, with its whole text to locate what matched. The starred ones have
 * no query.
 */
export type Found = { jid: string; brief: Brief; text: string; query: string };

export const foundKey = ({ jid, brief }: Found): string =>
  `found:${jid}:${brief.fromMe}:${brief.participant}:${brief.id}`;

/** Who wrote it, before its text. A person's own chat already says it. */
export function authorOf({ jid, brief }: Found, people: People): string {
  if (brief.fromMe) return 'Você: ';
  return jid.endsWith('@g.us') && brief.participant
    ? `${firstName(people.mentioned(brief.participant))}: `
    : '';
}

/** The results with one more page. A message that arrived since moves the pages by one. */
export function withPage(
  before: readonly Found[],
  data: unknown,
  query: string,
): { rows: Found[]; size: number } {
  if (!Array.isArray(data)) throw new Error(strange);
  const rows = new Map(before.map((found) => [foundKey(found), found]));
  for (const item of data) {
    const row = readFound(item);
    if (!row || row.jid === 'status@broadcast') continue;
    const found = { ...row, query };
    const key = foundKey(found);
    if (!rows.has(key)) rows.set(key, found);
  }
  return { rows: [...rows.values()], size: data.length };
}

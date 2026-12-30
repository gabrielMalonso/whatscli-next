import { createCipheriv, createHmac } from 'node:crypto';
import { getMediaKeys } from 'baileys';
import { sha256Of } from './media-facts.js';
import type { Store } from './store.js';

/**
 * WhatsApp names a favorite by a SHA-256 that is not always that of its file: some have been
 * written again since, with the same name. So a sticker has the name of its record everywhere,
 * and the file under it may have another hash, which `favorite_sticker_files` has.
 */

const FILES = '(SELECT sha256 FROM media_files)';
/** In a query of `favorite_stickers`: the SHA-256 of its file. */
export const FILE = `COALESCE((SELECT file FROM favorite_sticker_files
  WHERE sha256=favorite_stickers.sha256),favorite_stickers.sha256)`;
/** Its file is here. */
const HERE = `${FILE} IN ${FILES}`;
/** The same, or a file with the very hash of its name is. */
export const KEPT = `(${HERE} OR favorite_stickers.sha256 IN ${FILES})`;
/** A favorite whose file is here: only these are shown. */
export const READY = `favorite=1 AND state='stored' AND ${HERE}`;
/** One whose file is wanted, or that came by itself in a message after it was given up. */
export const WANTED = `favorite=1 AND (state='queued' OR (state='stored' AND NOT ${HERE})
  OR (state IN ('unavailable','deleted') AND ${KEPT}))`;

/** The name of the favorite, also of one taken out, that has this name or this file. */
export function favoriteName(
  store: Pick<Store, 'statement'>,
  sha256: string,
): string | undefined {
  const row = store
    .statement(
      `SELECT sha256 FROM favorite_stickers
        WHERE sha256=?1 OR sha256 IN (SELECT sha256 FROM favorite_sticker_files WHERE file=?1)
        ORDER BY favorite DESC, sha256=?1 DESC, changed_at DESC LIMIT 1`,
    )
    .get(sha256);
  return row && String(row.sha256);
}

/** What the file of a sticker can be, by its name or by one of them: first the one of its favorite. */
export function filesOf(
  store: Pick<Store, 'statement'>,
  sha256: string,
): string[] {
  const name = favoriteName(store, sha256);
  const file =
    name &&
    store
      .statement('SELECT file FROM favorite_sticker_files WHERE sha256=?')
      .get(name)?.file;
  return [...new Set([file, name, sha256])].filter(
    (one): one is string => typeof one === 'string',
  );
}

/** Notes the file that was proven to be of this favorite. */
export function noteFile(
  store: Pick<Store, 'db'>,
  sha256: string,
  file: string,
): void {
  if (file === sha256)
    store.db
      .prepare('DELETE FROM favorite_sticker_files WHERE sha256=?')
      .run(sha256);
  else
    store.db
      .prepare('INSERT OR REPLACE INTO favorite_sticker_files VALUES (?,?)')
      .run(sha256, file);
}

/**
 * The SHA-256 of a sticker as WhatsApp holds it, in base64. The SDK gives only the open file, and
 * the same file and key always close into the same bytes.
 */
export async function closedHash(
  file: Buffer,
  mediaKey: string,
): Promise<string> {
  const { cipherKey, iv, macKey } = await getMediaKeys(
    Buffer.from(mediaKey, 'base64'),
    'sticker',
  );
  const cipher = createCipheriv('aes-256-cbc', cipherKey, iv);
  const closed = Buffer.concat([cipher.update(file), cipher.final()]);
  const mac = createHmac('sha256', macKey!).update(iv).update(closed).digest();
  const whole = Buffer.concat([closed, mac.subarray(0, 10)]);
  return Buffer.from(sha256Of(whole), 'hex').toString('base64');
}

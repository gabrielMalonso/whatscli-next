import { createCipheriv, createHmac } from 'node:crypto';
import { getMediaKeys } from 'baileys';
import type { proto } from 'baileys';

export const mediaKey = Buffer.alloc(32, 7);

/** A generated file as WhatsApp's servers would hold it. */
export async function encrypted(
  body: Buffer,
  type: 'image' | 'audio' | 'video' | 'document' = 'image',
): Promise<Buffer> {
  const { cipherKey, iv, macKey } = await getMediaKeys(mediaKey, type);
  const cipher = createCipheriv('aes-256-cbc', cipherKey, iv);
  const ciphertext = Buffer.concat([cipher.update(body), cipher.final()]);
  const mac = createHmac('sha256', macKey!).update(iv).update(ciphertext);
  return Buffer.concat([ciphertext, mac.digest().subarray(0, 10)]);
}

export const image = (path: string): proto.IMessage => ({
  imageMessage: {
    url: `https://mmg.whatsapp.net/${path}`,
    directPath: `/${path}`,
    mimetype: 'image/jpeg',
    mediaKey,
    // As a stored message has it: text, not a number.
    fileLength: '20' as unknown as number,
  },
});

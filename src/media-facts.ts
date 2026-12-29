import { createHash } from 'node:crypto';
import type { mediaContent } from './media.js';

export type Media = ReturnType<typeof mediaContent>;

const DAY = 24 * 60 * 60_000;

/** Protobuf JSON keeps bytes as base64 text; the SDK's own objects keep them as bytes. */
export function hex(value: unknown): string | undefined {
  const bytes =
    typeof value === 'string'
      ? Buffer.from(value, 'base64')
      : value instanceof Uint8Array
        ? Buffer.from(value)
        : undefined;
  return bytes?.length === 32 ? bytes.toString('hex') : undefined;
}

export const sha256Of = (file: Buffer): string =>
  createHash('sha256').update(file).digest('hex');

export const declaredHash = (media: Media): string | undefined =>
  hex(media.fileSha256);

/** Until when WhatsApp's link says it is good (`oe`), unless it makes no sense. */
export function linkExpiry(media: Media, sentAt: number): number | null {
  const link = [media.url, media.directPath].find((value) =>
    value?.includes('oe='),
  );
  const value = link && /[?&]oe=([0-9a-f]{8})(?:&|$)/i.exec(link)?.[1];
  if (!value) return null;
  const at = parseInt(value, 16) * 1000;
  return at > sentAt && at < sentAt + 366 * DAY ? at : null;
}

/** The HTTP status anywhere in a failure's causes. */
export function httpStatus(error: unknown): number | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const status = Number(
      (cause as { output?: { statusCode?: unknown } }).output?.statusCode,
    );
    if (Number.isSafeInteger(status)) return status;
  }
  return undefined;
}

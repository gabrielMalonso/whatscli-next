import { bringMedia, cancelMedia } from '../bridge.ts';
import type { MediaRequest, StickerRequest } from '../bridge.ts';
import { OpenFiles } from '../media/files.ts';
import type { Files } from '../media/files.ts';

/** What the stickers of an account keep in memory once the panel is closed, for the next time. */
const limit = 8 * 1024 * 1024;
/** How many that were just sent are kept for their messages. */
const latest = 8;

const blobs = new Map<string, Blob>();

/** The files of the stickers that a panel shows, in memory only. They leave with the connection. */
export const stickerFiles = new OpenFiles(
  {
    bring: bringMedia,
    cancel: cancelMedia,
    toUrl: (blob) => {
      const url = URL.createObjectURL(blob);
      blobs.set(url, blob);
      return url;
    },
    dropUrl: (url) => {
      blobs.delete(url);
      URL.revokeObjectURL(url);
    },
  },
  limit,
);
const always = {};
export const filesOf = (account: string): Files =>
  stickerFiles.of(account, always);
/** What an address of these files shows, or null when it was let go. */
export const blobOf = (url: string): Blob | null => blobs.get(url) ?? null;

/**
 * The stickers that were just sent, by the message that has each one: it shows at once, instead of
 * going away until its file comes back.
 */
class SentStickers {
  private readonly sent = new Map<string, Blob>();

  keep(messageId: string, blob: Blob): void {
    this.sent.set(messageId, blob);
    const [oldest] = this.sent.keys();
    if (this.sent.size > latest) this.sent.delete(oldest!);
  }

  readonly of = (request: MediaRequest | StickerRequest): Blob | null =>
    ('messageId' in request &&
      request.fromMe &&
      // What is kept is the picture.
      !request.sound &&
      this.sent.get(request.messageId)) ||
    null;
}
export const sentStickers = new SentStickers();

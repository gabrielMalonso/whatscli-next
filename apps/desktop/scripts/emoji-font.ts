/**
 * Brings the font with every emoji, which is too large for the repository: a file of one of our
 * own releases. See `src/fonts/README.md`.
 */
import { fileURLToPath } from 'node:url';
import { bringFile } from './pinned-file.ts';

const font = {
  url: 'https://github.com/gabrielMalonso/whatscli-next/releases/download/emoji-font-1/emoji.ttf',
  path: fileURLToPath(new URL('../src/fonts/emoji.ttf', import.meta.url)),
  sha256: '5bc07da60952822d38a436ca8df552184b5c5003f2c8bac221a902822f6358d7',
};

export const bringEmoji = (wanted = font, pause?: number): Promise<void> =>
  bringFile({ what: 'The font with the emoji', ...wanted }, pause);

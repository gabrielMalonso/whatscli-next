/**
 * Brings the font with every emoji, which is too large for the repository: a file of one of our
 * own releases, always with the same bytes. See `src/fonts/README.md`.
 */
import { createHash } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

type Font = { url: string; path: string; sha256: string };

const font: Font = {
  url: 'https://github.com/gabrielMalonso/whatscli-next/releases/download/emoji-font-1/emoji.ttf',
  path: fileURLToPath(new URL('../src/fonts/emoji.ttf', import.meta.url)),
  sha256: '5bc07da60952822d38a436ca8df552184b5c5003f2c8bac221a902822f6358d7',
};

const hashOf = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

async function download({ url, sha256 }: Font): Promise<Uint8Array> {
  const answer = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!answer.ok) throw new Error(`the server answered ${answer.status}`);
  const bytes = new Uint8Array(await answer.arrayBuffer());
  const hash = hashOf(bytes);
  if (hash !== sha256)
    throw new Error(`the file is another one, with SHA-256 ${hash}`);
  return bytes;
}

/** Without the network when the right file is there. It fails before the app is built without it. */
export async function bringEmoji(
  wanted: Font = font,
  pause = 2000,
): Promise<void> {
  const { url, path, sha256 } = wanted;
  const here = await readFile(path).catch(() => null);
  if (here && hashOf(here) === sha256) return;
  for (let attempt = 1; ; attempt++) {
    try {
      const bytes = await download(wanted);
      // Two builds at once never read half of a file.
      const part = `${path}.${process.pid}`;
      try {
        await writeFile(part, bytes);
        await rename(part, path);
      } finally {
        await rm(part, { force: true });
      }
      return;
    } catch (cause) {
      if (attempt === 3)
        throw new Error(
          `The font with the emoji did not come, and the app is not built without it.\n` +
            `Put ${url}\nin ${path}\nwith SHA-256 ${sha256}, or try again with a network. See src/fonts/README.md.`,
          { cause },
        );
      await new Promise((done) => setTimeout(done, pause));
    }
  }
}

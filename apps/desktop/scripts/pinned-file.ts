/** Brings a file that is too large for the repository, always with the same bytes. */
import { createHash } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';

type Pinned = { what: string; url: string; path: string; sha256: string };

const hashOf = (bytes: Uint8Array): string =>
  createHash('sha256').update(bytes).digest('hex');

async function download({ url, sha256 }: Pinned): Promise<Uint8Array> {
  const answer = await fetch(url, { signal: AbortSignal.timeout(300_000) });
  if (!answer.ok) throw new Error(`the server answered ${answer.status}`);
  const bytes = new Uint8Array(await answer.arrayBuffer());
  const hash = hashOf(bytes);
  if (hash !== sha256)
    throw new Error(`the file is another one, with SHA-256 ${hash}`);
  return bytes;
}

/** Without the network when the right file is there. It fails before the app is built without it. */
export async function bringFile(wanted: Pinned, pause = 2000): Promise<void> {
  const { what, url, path, sha256 } = wanted;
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
          `${what} did not come, and the app is not built without it.\n` +
            `Put ${url}\nin ${path}\nwith SHA-256 ${sha256}, or try again with a network.`,
          { cause },
        );
      await new Promise((done) => setTimeout(done, pause));
    }
  }
}

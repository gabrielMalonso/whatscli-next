import { createHash, randomBytes } from 'node:crypto';
import {
  constants,
  lstatSync,
  readdirSync,
  statfsSync,
  unlinkSync,
} from 'node:fs';
import {
  copyFile,
  mkdir,
  open,
  readdir,
  rename,
  unlink,
} from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import {
  checkPrivatePath,
  ensurePrivateDirectory,
  isMissing,
} from './private-paths.js';

/** One file on its way in. Nothing sees it before `publish`. */
export type IncomingFile = {
  write(chunk: Buffer): Promise<void>;
  /** Its content's SHA-256, or undefined when it is not the one expected. */
  publish(
    expected: string | undefined,
  ): Promise<{ sha256: string; bytes: number } | undefined>;
  /** Removes what was not published. Safe to repeat. */
  discard(): Promise<void>;
};

/**
 * The kept files, named by the SHA-256 of their content in `media/` of the data directory.
 * It knows nothing about messages. Only the runtime that holds the writer lock uses it.
 */
export class MediaLibrary {
  private readonly root: string;
  private readonly incoming: string;

  constructor(directory: string) {
    this.root = join(directory, 'media');
    this.incoming = join(this.root, 'incoming');
  }

  /** Removes what an interrupted runtime left half written. */
  clean(): void {
    for (const name of this.leftovers()) unlinkSync(join(this.incoming, name));
  }

  freeBytes(directory = join(this.root, '..')): number {
    const { bavail, bsize } = statfsSync(directory);
    return bavail * bsize;
  }

  has(sha256: string, bytes?: number): boolean {
    try {
      const stat = lstatSync(this.path(sha256));
      return stat.isFile() && (bytes ?? stat.size) === stat.size;
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }

  async receive(): Promise<IncomingFile> {
    ensurePrivateDirectory(this.root);
    ensurePrivateDirectory(this.incoming);
    const path = join(this.incoming, randomBytes(16).toString('hex'));
    const file = await open(path, 'wx', 0o600);
    const hash = createHash('sha256');
    let bytes = 0;
    let state: 'open' | 'closed' | 'published' = 'open';
    const close = async () => {
      if (state !== 'open') return;
      state = 'closed';
      await file.close();
    };
    return {
      write: async (chunk) => {
        await file.writeFile(chunk);
        hash.update(chunk);
        bytes += chunk.length;
      },
      publish: async (expected) => {
        const sha256 = hash.digest('hex');
        if (expected !== undefined && expected !== sha256) return undefined;
        await file.sync();
        await close();
        const directory = join(this.root, sha256.slice(0, 2));
        ensurePrivateDirectory(directory);
        // The same name is the same content, so replacing one only repairs it.
        await rename(path, this.path(sha256));
        state = 'published';
        const parent = await open(
          directory,
          constants.O_RDONLY | constants.O_DIRECTORY,
        );
        try {
          await parent.sync();
        } finally {
          await parent.close();
        }
        return { sha256, bytes };
      },
      discard: async () => {
        if (state === 'published') return;
        await close();
        await unlink(path).catch((error: unknown) => {
          if (!isMissing(error)) throw error;
        });
      },
    };
  }

  /** The file, read whole and checked first; undefined when it is missing or damaged. */
  async read(
    sha256: string,
  ): Promise<{ bytes: number; source: Readable } | undefined> {
    const file = await open(
      this.path(sha256),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    ).catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
    if (!file) return undefined;
    let handed = false;
    try {
      const hash = createHash('sha256');
      let bytes = 0;
      for await (const chunk of file.createReadStream({
        start: 0,
        autoClose: false,
      }) as AsyncIterable<Buffer>) {
        hash.update(chunk);
        bytes += chunk.length;
      }
      if (hash.digest('hex') !== sha256) return undefined;
      const source = file.createReadStream({ start: 0 });
      handed = true;
      return { bytes, source };
    } finally {
      if (!handed) await file.close();
    }
  }

  /**
   * Copies a file to the same place under another directory, and checks the copy there.
   * False, without a copy, when the file is missing here or is not what its name says.
   */
  async copy(
    sha256: string,
    directory: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    const parent = join(directory, 'media', sha256.slice(0, 2));
    const path = join(parent, sha256);
    await mkdir(parent, { recursive: true, mode: 0o700 });
    try {
      await copyFile(this.path(sha256), path, constants.COPYFILE_EXCL);
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const hash = createHash('sha256');
    try {
      await file.chmod(0o600);
      for await (const chunk of file.createReadStream({
        autoClose: false,
        signal,
      }) as AsyncIterable<Buffer>)
        hash.update(chunk);
      await file.sync();
    } finally {
      await file.close();
    }
    if (hash.digest('hex') === sha256) return true;
    await unlink(path);
    return false;
  }

  /** Deletes every kept file, and nothing that is not one. */
  async erase(): Promise<void> {
    const names = async (directory: string, pattern: RegExp) => {
      try {
        return (await readdir(directory)).filter((name) => pattern.test(name));
      } catch (error) {
        if (isMissing(error)) return [];
        throw error;
      }
    };
    for (const folder of await names(this.root, /^[0-9a-f]{2}$/))
      for (const name of await names(join(this.root, folder), /^[0-9a-f]{64}$/))
        await this.remove(name);
  }

  async remove(sha256: string): Promise<void> {
    await unlink(this.path(sha256)).catch((error: unknown) => {
      if (!isMissing(error)) throw error;
    });
  }

  private path(sha256: string): string {
    return join(this.root, sha256.slice(0, 2), sha256);
  }

  private leftovers(): string[] {
    try {
      checkPrivatePath(this.root, 'directory');
      checkPrivatePath(this.incoming, 'directory');
      return readdirSync(this.incoming);
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
  }
}

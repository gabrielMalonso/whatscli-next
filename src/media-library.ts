import { createHash, randomBytes } from 'node:crypto';
import {
  constants,
  lstatSync,
  readdirSync,
  renameSync,
  statfsSync,
  unlinkSync,
} from 'node:fs';
import {
  copyFile,
  mkdir,
  open,
  readdir,
  rename,
  rmdir,
  unlink,
} from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import {
  checkPrivatePath,
  ensurePrivateDirectory,
  isMissing,
} from './private-paths.js';

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY,
  );
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

/** The file itself cannot be had, whatever else works. */
const unreadable = (error: unknown): boolean =>
  error instanceof Error &&
  'code' in error &&
  ['ENOENT', 'EACCES', 'EPERM', 'EIO', 'EISDIR', 'ELOOP', 'ENOTSUP'].includes(
    String(error.code),
  );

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
  private readonly discarded: string;

  constructor(directory: string) {
    this.root = join(directory, 'media');
    this.incoming = join(this.root, 'incoming');
    this.discarded = join(directory, 'media-deleted');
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
        await syncDirectory(directory);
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

  /** The same, in memory, for a small file. */
  async whole(sha256: string): Promise<Buffer | undefined> {
    const file = await this.read(sha256);
    if (!file) return undefined;
    const chunks: Buffer[] = [];
    for await (const chunk of file.source as AsyncIterable<Buffer>)
      chunks.push(chunk);
    return Buffer.concat(chunks);
  }

  /**
   * Copies files to the same places under a new directory and checks each copy there. Says which
   * are there; one that is missing, unreadable or not what its name says has no copy.
   */
  async copyAll(
    names: readonly string[],
    directory: string,
    signal: AbortSignal,
  ): Promise<Set<string>> {
    const media = join(directory, 'media');
    // Never the parents: a backup directory that went away must not come back half empty.
    await mkdir(media, { mode: 0o700 });
    const folders = new Set(names.map((name) => name.slice(0, 2)));
    for (const folder of folders)
      await mkdir(join(media, folder), { mode: 0o700 });
    const copied = new Set<string>();
    const queue = names.values();
    let failed = false;
    const work = async () => {
      for (const name of queue) {
        if (failed) return;
        signal.throwIfAborted();
        try {
          if (
            await this.copy(name, join(media, name.slice(0, 2), name), signal)
          )
            copied.add(name);
        } catch (error) {
          failed = true;
          throw error;
        }
      }
    };
    // A few at once: most of the time is waiting for the disk to confirm each file.
    const ended = await Promise.allSettled([work(), work(), work(), work()]);
    for (const one of ended) if (one.status === 'rejected') throw one.reason;
    for (const folder of folders) await syncDirectory(join(media, folder));
    await syncDirectory(media);
    return copied;
  }

  private async copy(
    sha256: string,
    path: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    try {
      await copyFile(this.path(sha256), path, constants.COPYFILE_EXCL);
    } catch (error) {
      if (!unreadable(error)) throw error;
      await unlink(path).catch(() => {});
      return false;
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

  /**
   * Takes every file away in one step, to be erased apart: what is kept from now on is never
   * among them. Returns how to undo it.
   */
  discardAll(): () => void {
    try {
      checkPrivatePath(this.root, 'directory');
    } catch (error) {
      if (isMissing(error)) return () => {};
      throw error;
    }
    ensurePrivateDirectory(this.discarded);
    const target = join(this.discarded, randomBytes(8).toString('hex'));
    renameSync(this.root, target);
    return () => renameSync(target, this.root);
  }

  /** Deletes the files taken away, now or by an earlier start, and nothing that is not one. */
  async erase(): Promise<void> {
    let failures = 0;
    const each = async (
      directory: string,
      pattern: RegExp,
      work: (path: string) => Promise<void>,
    ) => {
      let names: string[] = [];
      try {
        checkPrivatePath(directory, 'directory');
        names = await readdir(directory);
      } catch (error) {
        if (!isMissing(error)) failures++;
      }
      for (const name of names)
        if (pattern.test(name)) await work(join(directory, name));
      // Stays when something else is in it.
      await rmdir(directory).catch(() => {});
    };
    const remove = (path: string) =>
      unlink(path).catch((error: unknown) => {
        if (!isMissing(error)) failures++;
      });
    await each(this.discarded, /^[0-9a-f]{16}$/, (media) =>
      each(media, /^([0-9a-f]{2}|incoming)$/, (folder) =>
        each(folder, /^([0-9a-f]{64}|[0-9a-f]{32})$/, remove),
      ),
    );
    if (failures) throw new Error('Some kept files could not be deleted');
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

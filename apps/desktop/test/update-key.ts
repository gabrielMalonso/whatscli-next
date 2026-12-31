import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

const base64 = (...parts: (string | Buffer)[]): string =>
  Buffer.concat(parts.map((part) => Buffer.from(part))).toString('base64');

/** A key of the updates that lives only in a test, and signs as `tauri signer` does. */
export class UpdateKey {
  private readonly id = randomBytes(8);
  private readonly pair = generateKeyPairSync('ed25519');

  /** As `updates.pub` has it. */
  get publicKey(): string {
    const { x } = this.pair.publicKey.export({ format: 'jwk' });
    const key = base64('Ed', this.id, Buffer.from(x!, 'base64url'));
    return base64(`untrusted comment: a test\n${key}\n`);
  }

  sign(file: string, version: string): void {
    const by = this.pair.privateKey;
    const hash = createHash('blake2b512').update(readFileSync(file)).digest();
    const own = sign(null, hash, by);
    const trusted = `timestamp:1\tfile:${basename(file)}\tversion:${version}`;
    const whole = sign(null, Buffer.concat([own, Buffer.from(trusted)]), by);
    const lines = [
      'untrusted comment: a test',
      base64('ED', this.id, own),
      `trusted comment: ${trusted}`,
      whole.toString('base64'),
    ];
    writeFileSync(`${file}.sig`, base64(`${lines.join('\n')}\n`));
  }
}

/**
 * What the app needs to update itself: the app in one file, its signature by the key of the updates,
 * and `latest.json`, which says where they are. See docs/releasing.md.
 */
import {
  createHash,
  createPublicKey,
  verify as verifyBytes,
} from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const packed = 'WhatsNext.app.tar.gz';
export const signed = `${packed}.sig`;
export const manifest = 'latest.json';

const textOf = (base64: string): string[] =>
  Buffer.from(base64, 'base64').toString('utf8').split('\n');

/**
 * Fails unless the file is the one that this key signed as this version: the same that the app asks
 * before it takes it. Both are in the format of minisign, in base64 once more, as Tauri has them.
 */
export function checkSignature(
  file: string,
  signature: string,
  publicKey: string,
  version: string,
): void {
  const key = Buffer.from(textOf(publicKey)[1] ?? '', 'base64');
  const [, line = '', comment = '', whole = ''] = textOf(signature);
  const own = Buffer.from(line, 'base64');
  const trusted = comment.replace(/^trusted comment: /, '');
  if (key.length !== 42) throw new Error('The public key is not a key.');
  if (own.length !== 74 || !own.subarray(2, 10).equals(key.subarray(2, 10)))
    throw new Error('The file was not signed with the key that the app has.');
  const by = createPublicKey({
    format: 'jwk',
    key: {
      kty: 'OKP',
      crv: 'Ed25519',
      x: key.subarray(10).toString('base64url'),
    },
  });
  const hash = createHash('blake2b512').update(readFileSync(file)).digest();
  const said = Buffer.concat([own.subarray(10), Buffer.from(trusted)]);
  if (
    !verifyBytes(null, hash, by, own.subarray(10)) ||
    !verifyBytes(null, said, by, Buffer.from(whole, 'base64'))
  )
    throw new Error('The signature is not of this file.');
  if (!trusted.split('\t').includes(`version:${version}`))
    throw new Error(`The signature does not say that it is ${version}.`);
}

export function writeManifest(
  folder: string,
  version: string,
  notes: string,
  files: string,
): void {
  const signature = readFileSync(join(folder, signed), 'utf8').trim();
  const platform = { signature, url: `${files}/${packed}` };
  const said = {
    version,
    notes: notes.trim(),
    pub_date: new Date().toISOString(),
    platforms: { 'darwin-aarch64': platform },
  };
  writeFileSync(join(folder, manifest), `${JSON.stringify(said, null, 2)}\n`);
}

/** Whether what the app will read says the same as the files that go with it. */
export function checkManifest(
  folder: string,
  version: string,
  publicKey: string,
  files: string,
): void {
  const read = (name: string) => readFileSync(join(folder, name), 'utf8');
  const said = JSON.parse(read(manifest));
  const { signature, url } = said.platforms['darwin-aarch64'];
  if (
    said.version !== version ||
    url !== `${files}/${packed}` ||
    signature !== read(signed).trim()
  )
    throw new Error(`${manifest} does not say what the other files are.`);
  checkSignature(join(folder, packed), signature, publicKey, version);
}

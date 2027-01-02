# Backup and offline recovery

Online SQLite snapshot via the running runtime (works offline; no WhatsApp calls). Data is **unencrypted at rest**.

## Create backup

```sh
node dist/src/cli.js backup --out /absolute/private/backup-parent/snapshot-001 --with-media
```

`--with-media` adds a copy of the [kept media](../user/sending.md#kept-media). Without it the backup has only the database.

- `--out` must not exist; its parent must be owned `0700` with [trusted ancestry](privacy.md).
- Creates `0700` dir and `0600` files: `probe.sqlite`, `backup.pending.json`, and `backup.json` (published last via hard link; backup is incomplete without `backup.json`).
- **Included**: auth/Signal/app-state keys, messages, calls, tombstones/audits, intents, pending state, identity mappings, events.
- **Excluded**: locks, socket, `daemon.log`, QR images, downloaded/sent external files, kept media (unless `--with-media`), [profile pictures](../internals/storage.md#profile-pictures) (always: they are a cache), `observability.json` and `observability/`.
- **With media**: `scope` is `"sqlite-and-media"` instead of `"sqlite-only"`, and the files go to `media/<2 digits>/<SHA-256 of the content>`, each checked after the copy. `media: {files, bytes}` says how many went in, and `mediaNotIncluded: {files, bytes}` how many did not: all of them without `--with-media`, otherwise those missing, unreadable or damaged. Every backup is a whole copy; it is refused (`low-disk`) when it would leave less than 1 GiB free. 1 GB takes seconds; a backup that takes more than 2 minutes goes on after the command times out, and `backup.json` appears when it is complete.
- [Changes that wait](../user/chat-state.md#changes-that-wait-for-whatsapp) are in the database too: a runtime connected on the copy tries them, under the same checks.
- Keep a copy on another disk: one beside the original is lost with it.
- A runtime started on a copy without media finds them missing, and downloads again those WhatsApp still has.
- On failure/timeout, partial output is preserved (never reused); choose a new `--out`. Shutdown waits for an active backup before closing SQLite, but ends the copy of media, which leaves that backup incomplete.
- For a full-directory copy, `stop` the daemon, wait for PID exit, then copy the whole directory. Never copy a live `probe.sqlite` alone.

## Recover offline into a NEW directory

Stop the original runtime and confirm its PID exited. Never overwrite existing state or run two sessions with cloned credentials.

```sh
umask 077
backup_dir=/absolute/private/backup-parent/snapshot-001
new_data=/absolute/private/recovered-001

# 1. Verify manifest + SHA-256 + SQLite integrity, then copy into new_data, with the media if there are any
node --input-type=module - "$backup_dir" "$new_data" <<'JS'
import { constants, copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const [dir, target] = process.argv.slice(2);
const m = JSON.parse(readFileSync(join(dir, 'backup.json'), 'utf8'));
const src = join(dir, 'probe.sqlite');
if (m.state !== 'complete' || !['sqlite-only', 'sqlite-and-media'].includes(m.scope) || m.schemaVersion !== 1) throw new Error('Unsupported backup');
const h = createHash('sha256');
for await (const c of createReadStream(src)) h.update(c);
if (statSync(src).size !== m.bytes || h.digest('hex') !== m.sha256) throw new Error('Hash/size mismatch');
mkdirSync(target, { mode: 0o700 });
const dst = join(target, 'probe.sqlite');
copyFileSync(src, dst, constants.COPYFILE_EXCL);
const db = new DatabaseSync(dst, { readOnly: true });
try {
  const rows = db.prepare('PRAGMA integrity_check').all();
  if (rows.length !== 1 || rows[0]?.integrity_check !== 'ok' || db.prepare('PRAGMA user_version').get()?.user_version !== 1)
    throw new Error('Integrity check failed');
} finally { db.close(); }
// Each kept file is named by the SHA-256 of its content.
const media = join(dir, 'media');
let files = 0;
if (existsSync(media)) for (const folder of readdirSync(media)) {
  mkdirSync(join(target, 'media', folder), { recursive: true, mode: 0o700 });
  for (const name of readdirSync(join(media, folder))) {
    const file = createHash('sha256').update(readFileSync(join(media, folder, name))).digest('hex');
    if (file !== name) throw new Error('Media hash mismatch');
    copyFileSync(join(media, folder, name), join(target, 'media', folder, name), constants.COPYFILE_EXCL);
    files++;
  }
}
if (files !== (m.media?.files ?? 0)) throw new Error('Media count mismatch');
JS

# 2. Inspect offline
node dist/src/cli.js --data-dir "$new_data" start --offline
node dist/src/cli.js --data-dir "$new_data" status
node dist/src/cli.js --data-dir "$new_data" stop
```

Missing keys in an older snapshot do not prove actions never ran or authorize resending.

A backup made before 2026-12-10 is no longer repaired when this or a later version opens it, except for archives the server had already accepted ([accepted archive](../internals/read-unread.md#app-state-mutations-and-local-echoes)), reads it had already accepted ([accepted read](../internals/read-unread.md#accepted-read)) and chats the account had already read on another device ([own read receipts](../internals/read-unread.md#own-device-read-receipts)).

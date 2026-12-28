# Backup and offline recovery

Online SQLite snapshot via the running runtime (works offline; no WhatsApp calls). Data is **unencrypted at rest**.

## Create backup

```sh
node dist/src/cli.js backup --out /absolute/private/backup-parent/snapshot-001
```

- `--out` must not exist; its parent must be owned `0700` with [trusted ancestry](privacy.md).
- Creates `0700` dir and `0600` files: `probe.sqlite`, `backup.pending.json`, and `backup.json` (published last via hard link; backup is incomplete without `backup.json`).
- **Included**: auth/Signal/app-state keys, messages, tombstones/audits, intents, pending state, identity mappings, events.
- **Excluded**: locks, socket, `daemon.log`, QR images, downloaded/sent external files, [kept media](../user/sending.md#kept-media), `observability.json` and `observability/`.
- `mediaNotIncluded: {files, bytes}` says how many kept files stayed out. A runtime started on the recovered copy finds them missing and downloads again those WhatsApp still has; to keep them all, copy the original's `media/` directory (`cp -a`) into the new data directory before starting it.
- On failure/timeout, partial output is preserved (never reused); choose a new `--out`. Shutdown waits for an active backup before closing SQLite.
- For a full-directory copy, `stop` the daemon, wait for PID exit, then copy the whole directory. Never copy a live `probe.sqlite` alone.

## Recover offline into a NEW directory

Stop the original runtime and confirm its PID exited. Never overwrite existing state or run two sessions with cloned credentials.

```sh
umask 077
backup_dir=/absolute/private/backup-parent/snapshot-001
new_data=/absolute/private/recovered-001

# 1. Verify manifest + SHA-256 + SQLite integrity, then copy into new_data/probe.sqlite
node --input-type=module - "$backup_dir" "$new_data" <<'JS'
import { constants, copyFileSync, createReadStream, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
const [dir, target] = process.argv.slice(2);
const m = JSON.parse(readFileSync(join(dir, 'backup.json'), 'utf8'));
const src = join(dir, 'probe.sqlite');
if (m.state !== 'complete' || m.scope !== 'sqlite-only' || m.schemaVersion !== 1) throw new Error('Unsupported backup');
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
JS

# 2. Inspect offline
node dist/src/cli.js --data-dir "$new_data" start --offline
node dist/src/cli.js --data-dir "$new_data" status
node dist/src/cli.js --data-dir "$new_data" stop
```

Missing keys in an older snapshot do not prove actions never ran or authorize resending.

A backup made before 2026-12-10 is no longer repaired when this or a later version opens it, except for archives the server had already accepted ([accepted archive](../internals/read-unread.md#app-state-mutations-and-local-echoes)), reads it had already accepted ([accepted read](../internals/read-unread.md#accepted-read)) and chats the account had already read on another device ([own read receipts](../internals/read-unread.md#own-device-read-receipts)).

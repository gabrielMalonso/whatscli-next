# Privacy and trusted paths

Credentials, messages, [calls](../user/history.md#calls-calls), intents, deletion audits, quote snapshots, [kept media](../user/sending.md#kept-media), [profile pictures](../internals/storage.md#profile-pictures), and backups are **unencrypted at rest**. Keep them out of Git and public reports. Checks protect against other local UIDs; the runtime user and root remain trusted.

## Path rules

- Canonical path (no symlinks, including macOS `/tmp`/`/var` aliases).
- Every ancestor owned by runtime user or root, no group/world write (root-owned sticky temp dirs allowed).
- Final directory owned by runtime user, `0700`; files and socket `0600`; socket path `<= 100` bytes.
- Unsafe paths fail with `PRECONDITION_FAILED` before any SQLite/RPC I/O and never auto-repair permissions or locks. See [error codes](../user/output.md#error-codes).
- Kept media are `media/<2 digits>/<SHA-256 of the content>`, `0600` in `0700` directories, without name or extension. No log, event or diagnostic names one.
- Profile pictures are `profile-pictures/<SHA-256 of the content>`, with the same modes, only for those a client asked for. No log, event or diagnostic has one, its address or whose it is.
- Of a call, the database has who, when and how it ended, and not its keys, the servers of its media, or the stanza. The journal has only its ID, state and outcome, and no log has any of it. For a call made here, the record of its key has who was called, and the journal the key without the person. Its [sound](../internals/calls.md#the-sound) passes through the memory of the runtime, over the private socket, and is never written: no file, log, event or diagnostic has any of it, or says how much there was. [Observability](observability.md), when it is on, has the request that opened it, as any other.
- `downloads` write `0600` without overwriting; `send-file` has no general file sandbox; `backup` requires an existing `0700` parent and nonexistent `--out`.

## Sanitized diagnostics

- Stdout = JSON responses; stderr = sanitized JSON diagnostics (`daemon.log` in background mode).
- Excludes raw SDK objects, credentials, message bodies, exception causes/stacks, and parser excerpts. Unknown SDK logs become `"SDK diagnostic"`.
- [Observability](observability.md) is opt-in, local-only, uses HMAC-SHA256 digests (no raw content/JIDs), and makes no uploads.

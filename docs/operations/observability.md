# Local observability

Opt-in, local-only JSONL technical telemetry for diagnosing CLI, transport, and runtime behavior. Disabled by default, uploads nothing, and excludes message content, credentials, phone numbers/JIDs, filenames, paths, and raw SDK objects.

## Enable, disable, and status

```sh
node dist/src/cli.js --account example observability enable
node dist/src/cli.js --account example observability status
node dist/src/cli.js --account example observability disable
```

- Works offline without a daemon and never opens SQLite or contacts WhatsApp.
- Configuration persists in private `observability.json` (`0600`) inside the data directory and survives restarts.
- A running daemon watches `observability.json` and reconciles changes automatically (polling on requests if the watcher degrades).
- `observability status` reports `configured` (`true|false|null`), `enabled`, `effective`, `degraded`, `dropped`, `session`, `generation`, `limits`, `directory`, `scope: "process-counters"`, and `captureCompleteness` (`"partial"` if `degraded || dropped > 0`, else `"unknown"`). `status` returns a compact subset of these fields; `observability status` is never compacted.
- `configured: null` with `degraded: false` means never configured. `configured: null` with `degraded: true` means `observability.json` exists but is malformed, unreadable, written by a release before [#68](https://github.com/gabrielMalonso/whatscli-next/pull/68), or unsafe (owner or permissions): nothing is recorded, and `enable`/`disable` fail with `LOCAL_STATE` without replacing it, because a new secret would break the link with digests already recorded. Restore it as an owned `0600` file, or move it away to start a new configuration. An unsafe data directory reports the same status, but `enable`/`disable` fail with `PRECONDITION_FAILED`; make it an owned `0700` directory.
- `observability query` never logs itself.

## What is recorded

| Origin                   | Records                                                                                                                                                                                  |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cli`                    | Command completion, errors, output bytes, counts, and bounded selectors.                                                                                                                 |
| `rpc`, `daemon`, `probe` | Wire transport attempts, parser failures, byte counts, and timings.                                                                                                                      |
| `runtime`                | Execution, invocation vs replay, recovery/lifecycle, sanitized diagnostics, receipts, and 60s process samples (`rssBytes`, `heapUsedBytes`, `cpuUserMs`/`cpuSystemMs`, `uptimeSeconds`). |

- **Categories**: `command`, `transport`, `parser`, `execution`, `lifecycle`, `diagnostic`, `process`.
- **Row shape**: `{schema: 1, at, origin, category, session, generation, ...allowlistedFields}` (`at` is ISO-8601 UTC).
- **Time waited on purpose**: a request of [`events` that waits](../internals/overview.md#hearing-of-a-change) has `waitedMs`, and its `durationMs` leaves that time out, so it does not look slow.
- **Recording timing**: daemon/probe capture runs **after** the response is written, so logging does not sit on the response critical path.
- **Opaque identifiers**: selected keys, queries, resources, message IDs, destinations, and participants are hashed with domain-separated HMAC-SHA256 truncated to 24 hex characters (96 bits), using a per-directory secret in `observability.json`. Digests remain linkable within the same generation across restarts; PN and LID values are hashed separately.

## Retention and limits

| Bound       | Value                                                         |
| ----------- | ------------------------------------------------------------- |
| Max age     | 5 UTC days                                                    |
| Total cap   | 8 MiB / 31 segments (32 files)                                |
| Segment cap | 256 KiB (`YYYY-MM-DD-NN.jsonl`; `NN` goes on to `100` and up) |
| Line cap    | 4 KiB (oversized lines dropped)                               |
| Sample rate | Every 60s while enabled                                       |

Maintenance runs during the 60s process sample while enabled, deleting segments older than 5 days or above the file/byte cap. Retention does not apply to SQLite or `daemon.log`. [SQLite backups](backup.md) exclude `observability.json` and `observability/`.

## Querying logs

```sh
node dist/src/cli.js --account example observability query \
  --from 2026-10-20T00:00:00.000Z --to 2026-10-20T23:59:59.999Z \
  --origin cli --command search --code OK --limit 50

node dist/src/cli.js --account example observability query \
  --correlation 444444444444444444444444 --limit 100
```

- Works offline without a daemon. `--limit` is `1`–`500` (default `100`).
- Returns `{records, matched, truncated, nextCursor, segments, bytes}`. When `truncated: true`, pass `--cursor <nextCursor>` with identical filters.
- Capture is best effort: missing or dropped rows never change operation semantics, never prove nondelivery, and never authorize retrying a send. Durable `events` and `request --key` remain authoritative.

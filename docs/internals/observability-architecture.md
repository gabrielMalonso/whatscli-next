# Observability architecture

Observability is a lean, opt-in synchronous JSONL logger (`src/observability.ts`) with no background queue, lockfile, spool, or separate service. See [operations/observability.md](../operations/observability.md) for CLI usage, limits, and query syntax.

## Design

- **Configuration**: stored in private `observability.json` (`0600`, written atomically via temp file + rename) containing `{enabled, session, salt, generation}`. `configureObservability` validates trusted private ancestry before writing and refuses to replace a file it cannot read.
- **Direct append**: when enabled, `Observability.record()` builds an allowlisted `{schema: 1, at, origin, category, session, generation, ...fields}` line (`<= 4096` bytes), selects the current UTC-day segment (`YYYY-MM-DD-NN.jsonl`, rotating at 256 KiB, ordered by day and then by number, which can pass `99`), and appends with `O_CREAT | O_APPEND | O_WRONLY | O_NOFOLLOW` (`0600`).
- **Post-response capture**: in `daemon.ts` and `probe.ts`, telemetry is recorded **after** writing the response so logging stays off the request latency path.
- **Process watcher & sampler**: `observeProcess()` (`src/observability-runtime.ts`) watches `observability.json` with `fs.watch` (falling back to per-request `reconcile()` if `watchDegraded` becomes `true`). While enabled, a 60s unref'd timer logs `process` metrics and calls `observer.maintain()` to prune segments older than 5 UTC days or over the 31-segment / 8 MiB cap.
- **Hashing**: `opaque(scope, value)` computes `HMAC-SHA256(salt, "${scope}:${value}")` truncated to 24 hex chars (96 bits).

## Failure boundaries

- Any oversized line (`> 4096` bytes) or filesystem error increments `dropped` (and sets `degraded = true` on I/O errors) without throwing or affecting any CLI/runtime operation.
- `status()` returns process-local counters (`degraded`, also `true` while the configuration is unreadable; `dropped`, `captureCompleteness: degraded || dropped > 0 ? "partial" : "unknown"`).
- `queryObservability()` validates private ancestry, reads segments with `O_RDONLY | O_NOFOLLOW`, skips malformed/oversized files or lines, filters in memory, and paginates with a numeric `nextCursor`.

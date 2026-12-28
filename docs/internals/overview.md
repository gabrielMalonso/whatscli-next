# Architecture overview

```text
agent → CLI → private Unix socket → daemon → dispatch → runtime → Baileys
                                                            ↓
                                                          SQLite
```

## Ownership and transport

- **Single writer**: only the daemon (or standalone JSONL `probe`) owns the WhatsApp connection and SQLite handle, enforced by a lifetime SQLite writer lock. Never run two runtimes against one data directory.
- **Account selection**: the CLI resolves `--account NAME` / `WHATSCLI_ACCOUNT` to `accounts/<lowercase-name>` under the platform state dir (or `--data-dir` / `WHATSCLI_DATA_DIR`), passing only the resolved directory to the daemon. Socket paths must be `<= 100` bytes.
- **Lean CLI startup**: each CLI invocation runs without loading Baileys, SQLite, or the runtime. RPC is one newline-delimited JSON request/response per call (8 MiB response cap). Compact formatting and `--max-text` run in the CLI after the response arrives; socket payloads are unchanged.
- **Unified dispatch**: `dispatch.ts` handles parsing, `--expect-account` verification (via `expectAccount` on the request before any read/write/SDK call), the caller's `beforeExecute` refusal (the daemon refuses all but `status` while stopping), runtime execution, envelope assembly, and the error boundary for both `daemon.ts` and `probe.ts`. Observability recording runs **post-response** without `AsyncLocalStorage`.
- **Wire correlation**: `id` is reserved for RPC correlation; `download` uses `messageId`.

## Media over the socket

Any client of the socket can receive a file without writing it to disk. The CLI has no command for it: its stdout is JSON.

- **Request**: `{"command": "download", "jid", "messageId", "stream": true}` in place of `path`. `"reupload": true` lets the runtime ask the phone for a file WhatsApp no longer has; without it the answer is `PRECONDITION_FAILED`, `media-expired`, and the phone is not asked. WhatsApp's servers say that they no longer have a file with HTTP 404, 410 or, for older ones, 403. The phone is asked once at most: when WhatsApp still does not have the file after its answer, the reason is `media-unavailable`.
- **Answer**: the usual JSON line, with `data: {mimetype, bytes}` as the sender declared them, or a refusal and nothing else. After an `ok: true` line come blocks: a 4-byte big-endian length and that many bytes. An empty block ends them, and one last JSON line follows: `{id, ok: true, data: {bytes, sha256}}`, or an error.
- **Only the last line vouches for the file.** WhatsApp's integrity check covers the whole file, so it can fail after every byte was sent. A connection closed without that line also means the file is not whole.
- **Limits**: 3 streams at once per runtime (`too-many-media-streams`), 64 MiB per file, 60 s for the phone, 60 s without a byte from WhatsApp (`media-stalled`). View-once messages are refused (`view-once`).
- **Pace and end**: the runtime reads from WhatsApp only as fast as the client reads, and holds a few blocks at most. Closing the connection cancels the transfer and nothing else; stopping the runtime ends them all. A client that reads nothing for 150 s is disconnected, as in any command.
- **Nothing is kept**: no content, thumbnail or file name goes to disk, to the log or to observability.
- **Previews**: `messages` with `"include": ["media-preview"]` adds `thumbnail` (base64 JPEG, or PNG for a sticker, up to 32 KiB) and `waveform` (base64, one level per byte) to `media`, never for a view-once message.

## Persistence and evidence

- All durable state (auth keys, messages, tombstones/audits, immutable operation intents, pending chat state, identity mappings, events) lives in `probe.sqlite`, **unencrypted at rest**.
- Send/mutation intents and generated message IDs commit before SDK invocation. Exact-key replay returns the original record without another SDK call. Body/search/tombstone/journal updates commit atomically.

## Source map

| Area                        | Modules                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CLI & response formatting   | [cli.ts](../../src/cli.ts), [cli-options.ts](../../src/cli-options.ts), [cli-command.ts](../../src/cli-command.ts), [cli-start.ts](../../src/cli-start.ts), [cli-observability.ts](../../src/cli-observability.ts), [cli-help.ts](../../src/cli-help.ts), [response.ts](../../src/response.ts), [paths.ts](../../src/paths.ts), [private-paths.ts](../../src/private-paths.ts)                                                                                                                                                           |
| Daemon, probe & RPC         | [daemon.ts](../../src/daemon.ts), [probe.ts](../../src/probe.ts), [dispatch.ts](../../src/dispatch.ts), [rpc.ts](../../src/rpc.ts), [protocol.ts](../../src/protocol.ts)                                                                                                                                                                                                                                                                                                                                                                 |
| Runtime & operations        | [runtime.ts](../../src/runtime.ts), [operations.ts](../../src/operations.ts), [health.ts](../../src/health.ts), [wa-version.ts](../../src/wa-version.ts), [protocol-signals.ts](../../src/protocol-signals.ts), [frame-census.ts](../../src/frame-census.ts), [pairing.ts](../../src/pairing.ts)                                                                                                                                                                                                                                         |
| Storage & auth              | [store.ts](../../src/store.ts), [store-contacts.ts](../../src/store-contacts.ts), [store-messages.ts](../../src/store-messages.ts), [store-history.ts](../../src/store-history.ts), [store-evidence.ts](../../src/store-evidence.ts), [store-chats.ts](../../src/store-chats.ts), [store-schema.ts](../../src/store-schema.ts), [store-types.ts](../../src/store-types.ts), [store-classify.ts](../../src/store-classify.ts), [store-codec.ts](../../src/store-codec.ts), [auth.ts](../../src/auth.ts), [backup.ts](../../src/backup.ts) |
| Identity, routing & content | [output.ts](../../src/output.ts), [identity.ts](../../src/identity.ts), [send-route.ts](../../src/send-route.ts), [quoted-text.ts](../../src/quoted-text.ts), [reaction.ts](../../src/reaction.ts), [contact-card.ts](../../src/contact-card.ts), [message-edits.ts](../../src/message-edits.ts), [media.ts](../../src/media.ts)                                                                                                                                                                                                         |
| Observability & diagnostics | [observability.ts](../../src/observability.ts), [observability-runtime.ts](../../src/observability-runtime.ts), [observability-context.ts](../../src/observability-context.ts), [diagnostics.ts](../../src/diagnostics.ts), [errors.ts](../../src/errors.ts)                                                                                                                                                                                                                                                                             |

See [storage](storage.md), [message content](message-content.md), [read/unread internals](read-unread.md), [observability architecture](observability-architecture.md), and [Baileys dependency](baileys.md).

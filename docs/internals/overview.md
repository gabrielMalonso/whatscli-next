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

## Persistence and evidence

- All durable state (auth keys, messages, tombstones/audits, immutable operation intents, pending chat state, identity mappings, events) lives in `probe.sqlite`, **unencrypted at rest**.
- Send/mutation intents and generated message IDs commit before SDK invocation. Exact-key replay returns the original record without another SDK call. Body/search/tombstone/journal updates commit atomically.

## Source map

| Area                        | Modules                                                                                                                                                                                                                                                                                                                          |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CLI & response formatting   | [cli.ts](../../src/cli.ts), [response.ts](../../src/response.ts), [paths.ts](../../src/paths.ts), [private-paths.ts](../../src/private-paths.ts)                                                                                                                                                                                 |
| Daemon, probe & RPC         | [daemon.ts](../../src/daemon.ts), [probe.ts](../../src/probe.ts), [dispatch.ts](../../src/dispatch.ts), [rpc.ts](../../src/rpc.ts), [protocol.ts](../../src/protocol.ts)                                                                                                                                                         |
| Runtime & operations        | [runtime.ts](../../src/runtime.ts), [operations.ts](../../src/operations.ts), [health.ts](../../src/health.ts), [wa-version.ts](../../src/wa-version.ts), [protocol-signals.ts](../../src/protocol-signals.ts), [frame-census.ts](../../src/frame-census.ts), [pairing.ts](../../src/pairing.ts)                                 |
| Storage & auth              | [store.ts](../../src/store.ts), [store-schema.ts](../../src/store-schema.ts), [store-types.ts](../../src/store-types.ts), [store-classify.ts](../../src/store-classify.ts), [store-codec.ts](../../src/store-codec.ts), [auth.ts](../../src/auth.ts), [backup.ts](../../src/backup.ts)                                           |
| Identity, routing & content | [output.ts](../../src/output.ts), [identity.ts](../../src/identity.ts), [send-route.ts](../../src/send-route.ts), [quoted-text.ts](../../src/quoted-text.ts), [reaction.ts](../../src/reaction.ts), [contact-card.ts](../../src/contact-card.ts), [message-edits.ts](../../src/message-edits.ts), [media.ts](../../src/media.ts) |
| Terminal interface          | [tui-cli.ts](../../src/tui-cli.ts), [tui.ts](../../src/tui.ts), [tui-model.ts](../../src/tui-model.ts), [tui-view.ts](../../src/tui-view.ts), [tui-screen.ts](../../src/tui-screen.ts), [tui-input.ts](../../src/tui-input.ts), [tui-notify.ts](../../src/tui-notify.ts), [tui-ssh.ts](../../src/tui-ssh.ts)                     |
| Observability & diagnostics | [observability.ts](../../src/observability.ts), [observability-runtime.ts](../../src/observability-runtime.ts), [observability-context.ts](../../src/observability-context.ts), [diagnostics.ts](../../src/diagnostics.ts), [errors.ts](../../src/errors.ts)                                                                     |

See [storage](storage.md), [message content](message-content.md), [read/unread internals](read-unread.md), [observability architecture](observability-architecture.md), and [Baileys dependency](baileys.md).

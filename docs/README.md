# WhatsNext Documentation

**WhatsApp for Agents.** Start with the [Agent runbook](user/agents.md) for daily CLI usage, or [Getting started](user/getting-started.md) to install and pair. Run `node dist/src/cli.js help` for the JSON command reference.

## User guides

- [Agent runbook](user/agents.md): env defaults, triage, safe sends, and `--if-latest-incoming`.
- [JSON output](user/output.md): compact format, omitted defaults, `--max-text`, and error codes.
- [Sending, replies, media, and evidence](user/sending.md): `send`, quotes, files, cards, durable keys, `--wait-ack-ms`, PN routes, and `download`.
- [History and search](user/history.md): `chats`, `messages`, `search`, `calls`, edits, reactions, and deletions.
- [Chat state](user/chat-state.md): `--if-latest-incoming`, `incoming --after`, pending intents, and observations.
- [Recipient identity](user/identity.md): exact JIDs, `resolve`, `contact`, `contacts`, and `linkedPeer`.

## Operations

- [Runtime and recovery](operations/runtime.md): connection states, retries, protocol signals, and shutdown.
- [Running under systemd](operations/systemd.md): `start --foreground`, exit codes, and unit file.
- [Backup and recovery](operations/backup.md): online SQLite snapshots and offline recovery.
- [Privacy](operations/privacy.md): trusted paths, permissions, and sanitized diagnostics.
- [Observability](operations/observability.md): opt-in local JSONL logs and queries.
- [Builds and upgrades](operations/release.md): build verification, fingerprints, the bundle without `node_modules`, and upgrades.

## Internals & contributing

Read [CONTRIBUTING.md](../CONTRIBUTING.md) and [AGENTS.md](../AGENTS.md).

- [Product decisions](decisions.md): rules every change and SDK overhaul must keep, with the tests that pin them. Check it before changing behavior.
- [Architecture overview](internals/overview.md): ownership, dispatch, transport, and source map.
- [Storage](internals/storage.md): SQLite schema, indexes, statement caching, and query invariants.
- [Message content](internals/message-content.md): vCards, edits, revocations, and activity.
- [Read/unread internals](internals/read-unread.md): SDK app-state echoes, pending resolution, and own-device receipts.
- [WhatsApp Web parity](internals/web-parity.md): how to compare the CLI with WhatsApp Web and decide each difference with the owner.
- [Observability architecture](internals/observability-architecture.md): lean JSONL logger design.
- [Baileys dependency](internals/baileys.md): pinned owned SDK releases and update workflow.
- [Calls](internals/calls.md): how the calls that are seen are kept, what voice calls must do when they are done, and the order of the work.
- [Calls: what is known](internals/calls-reference.md): what WhatsApp Web, Baileys and the call engine do, for who builds calls.

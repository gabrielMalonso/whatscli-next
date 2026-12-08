# Documentation

Start with [Getting started](user/getting-started.md) to install and pair, or [Agent quick reference](user/agents.md) for compact agent workflows. Run `node dist/src/cli.js help` for the JSON command reference. All examples use fictional identifiers.

## Using the CLI

- [Agent quick reference](user/agents.md): env defaults, compact triage, safe sends, and `--if-latest-incoming`.
- [JSON output](user/output.md): compact JSON contract, omitted defaults, `--max-text`, and error codes.
- [Recipient identity](user/identity.md): exact JIDs, phone resolution, contact lookup, and `linkedPeer`.
- [History and search](user/history.md): chat filters, pagination, edits, reactions, and deletions.
- [Sending and media](user/sending.md): text, files, contact cards, `--wait-ack-ms`, PN routes, and downloads.
- [Quoted replies](user/quoted-replies.md): exact quote selectors and eligibility limits.
- [Chat state](user/chat-state.md): `--if-latest-incoming`, `incoming --after`, pending intents, and observations.
- [Command results and retry rules](user/evidence.md): durable keys, receipts, and timeout handling.

## Operations

- [Runtime and recovery](operations/runtime.md): connection states, retries, protocol signals, and shutdown.
- [Running under a supervisor](operations/systemd.md): `start --foreground`, exit codes, and `systemd --user`.
- [Privacy](operations/privacy.md): trusted paths, permissions, and sanitized diagnostics.
- [Backup and recovery](operations/backup.md): online SQLite snapshots and offline recovery.
- [Observability](operations/observability.md): opt-in local JSONL logs and queries.
- [Builds and upgrades](operations/release.md): build verification, fingerprints, and package checks.

## Internals & contributing

Read [CONTRIBUTING.md](../CONTRIBUTING.md) and [AGENTS.md](../AGENTS.md) first.

- [Architecture overview](internals/overview.md): ownership, dispatch, transport, and source map.
- [Storage](internals/storage.md): SQLite schema, indexes, statement caching, and upgrades.
- [Message content and observations](internals/message-content.md): vCards, edits, revocations, and activity.
- [Read/unread internals](internals/read-unread.md): SDK app-state echoes, pending resolution, and own-device receipts.
- [Observability architecture](internals/observability-architecture.md): lean JSONL logger design and failure boundaries.
- [Baileys dependency](internals/baileys.md): pinned owned SDK releases and update workflow.

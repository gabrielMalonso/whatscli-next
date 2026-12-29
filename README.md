<p align="center">
  <img src="docs/assets/icon.png" alt="WhatsNext icon" width="128" height="128">
</p>

# WhatsNext

**WhatsApp for Agents.**

Connect your WhatsApp account once to a local background daemon and let any AI agent read, search, triage, and reply safely over a lean, JSON-only CLI.

[![CI](https://github.com/gabrielMalonso/whatscli-next/actions/workflows/ci.yml/badge.svg)](https://github.com/gabrielMalonso/whatscli-next/actions/workflows/ci.yml)
[![Node 24.x](https://img.shields.io/badge/node-24.18%2B-339933)](package.json)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

---

## Why WhatsNext?

Most WhatsApp wrappers are built for humans or brittle chatbots. Agents need a different contract: small token footprints, strict safety against duplicate sends, and honest state instead of optimistic guesses.

- **Built for agents, not humans** — Every command prints one compact, token-efficient JSON object to `stdout` (diagnostics on `stderr`). Truncate long bodies with `--max-text`, and invoke commands fast without loading Baileys or SQLite per call. Works with any agent that can run shell commands (Claude Code, Codex, OpenClaw, or your own scripts).
- **Safe sends with durable idempotency** — Every `send`, `send-file`, `send-sticker`, `send-contact`, and `react` requires a stable `--key`. The intent and message ID commit to SQLite _before_ calling WhatsApp. Replaying the same key never resends; uncertain sends are never retried automatically.
- **Race-safe triage** — Mark chats read or archived with `--if-latest-incoming` guards so an agent never swallows a new message that arrived while it was thinking.
- **Explicit identity & evidence** — Never guesses phone numbers from LIDs or addresses recipients by display name. Keeps command execution, server acceptance (`--wait-ack-ms`), delivery, and read receipts as separate evidence.
- **Local-first, single-writer architecture** — One background daemon per account directory owns the WhatsApp connection (via pinned [Baileys](https://github.com/WhiskeySockets/Baileys)) and SQLite writes. CLI clients talk to it over a private Unix socket inside a `0700` directory. No cloud relay, no third-party middleware.

## How an agent uses it

```sh
# 1. Bind the session once (flags override env vars)
export WHATSCLI_ACCOUNT=personal
export WHATSCLI_EXPECT_ACCOUNT=12025550199
export WHATSCLI_MAX_TEXT=400

# 2. Verify the daemon is connected
node dist/src/cli.js status

# 3. Triage unread direct chats
node dist/src/cli.js chats --unread true --archived not-true --kind direct --include contact,last-message --limit 20

# 4. Read recent messages in a chat
node dist/src/cli.js messages --jid '12025550101@s.whatsapp.net' --limit 20

# 5. Reply with a durable idempotency key and wait for server ack
node dist/src/cli.js send --jid '12025550101@s.whatsapp.net' --key 'reply-2026-001' \
  --text 'Got it — I will send the update shortly.' --wait-ack-ms 5000

# 6. Mark read only if no newer incoming message arrived
node dist/src/cli.js read --jid '12025550101@s.whatsapp.net' --key 'read-2026-001' \
  --if-latest-incoming 'FICTIONAL-IN-001'
```

## Architecture

```text
Agent / CLI  ──▶  Private Unix Socket (0600)  ──▶  Daemon (single writer)  ──▶  WhatsApp (Baileys)
                                                         │
                                                         ▼
                                                   Local SQLite
```

- **One account per data directory**: credentials, SQLite store, request keys, and daemon lock stay isolated per session.
- **Scope guardrails**: run with `start --offline` for local-only inspection, `start --allow-jid EXACT_JID` to restrict operations to one chat, and `--expect-account` to prevent acting on the wrong linked number.

## Three separate items

- **The CLI**, at the root of this repository: what agents use, and what the rest of this page is about.
- **The terminal interface**, in [`apps/tui`](apps/tui/README.md): for people, installed only by who wants it.
- **The desktop app**, in [`apps/desktop`](apps/desktop/README.md): for people, installed only by who wants it.

## Quick start

Requires **Node.js 24.18+ (24.x)** and **pnpm 10.24.0** (Linux tested; macOS uses the same Unix socket design but is unverified; installed from source, no npm package published).

```sh
git clone https://github.com/gabrielMalonso/whatscli-next.git
cd whatscli-next
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm verify:build
node dist/src/cli.js help
```

Start a daemon and pair your WhatsApp account (QR code or pairing code):

```sh
node dist/src/cli.js --account personal start
node dist/src/cli.js --account personal pair qr
# or: node dist/src/cli.js --account personal pair code --phone 12025550100
```

See [Getting started](docs/user/getting-started.md) for data directories, pairing confirmation, systemd supervision, and environment defaults (`WHATSCLI_ACCOUNT`, `WHATSCLI_DATA_DIR`, `WHATSCLI_EXPECT_ACCOUNT`, `WHATSCLI_MAX_TEXT`).

## Capabilities

| Area              | What you can do                                                                                                                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Read & search** | List and filter local chats, read message history, search locally stored text, inspect edits, reactions, and deletions.                                                                                                                |
| **Identity**      | Resolve international phone numbers, inspect contact identity evidence, and see each proven PN/LID pair as one conversation.                                                                                                           |
| **Send & media**  | Send text, quoted replies, documents (up to 64 MiB), and contact cards with durable `--key` idempotency; received and sent files are kept on your disk from the moment they arrive ([on by default](docs/user/sending.md#kept-media)). |
| **Chat state**    | Manage read/unread and archive/unarchive state with `--if-latest-incoming` precondition guards and `incoming --after` catch-up loops.                                                                                                  |
| **Operations**    | Inspect connection and recovery diagnostics, run under `systemd --user`, take online backups, with or without the kept media, and enable opt-in local JSONL observability.                                                             |

## Important notes & limitations

- **Unofficial client**: connects to WhatsApp Web via [Baileys](https://github.com/WhiskeySockets/Baileys) and is not affiliated with or endorsed by WhatsApp or Meta.
- **Local data is not encrypted at rest**: credentials, SQLite databases, QR images, logs, backups, and every kept photo, video, audio and document are stored in plaintext inside your private `0700` data directory. Keep them private and out of Git.
- **Honest state boundaries**: local history is always partial, `ok: true` does not prove delivery, and uncertain sends are never retried automatically.

## Documentation

Browse the full [documentation index](docs/README.md) or jump straight to:

- [Getting started](docs/user/getting-started.md) — installation, pairing, env defaults, and data directories.
- [Agent runbook](docs/user/agents.md) — daily agent loop, triage, guards, and safe retry rules.
- [JSON output contract](docs/user/output.md) — compact JSON defaults, `--max-text`, and error codes.
- [Sending, replies, media, and evidence](docs/user/sending.md) — `--key`, `--wait-ack-ms`, quotes, files, and downloads.
- [History and search](docs/user/history.md) — filters, pagination, edits, reactions, and deletions.
- [Runtime and recovery](docs/operations/runtime.md) — connection states, retries, shutdown, and limits.
- [Product decisions](docs/decisions.md) — rules every change and SDK overhaul must keep, with the tests that pin them.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for local checks and PR guidelines, [AGENTS.md](AGENTS.md) for repository invariants, [docs/decisions.md](docs/decisions.md) for product decisions, and [docs/internals/overview.md](docs/internals/overview.md) for architecture.

## License

[MIT](LICENSE)

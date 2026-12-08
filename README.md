# whatscli-next

A small, JSON-only WhatsApp CLI for agents. Read locally stored conversations, send messages and files, and manage chat state over a private Unix socket.

Built with TypeScript, SQLite, and [Baileys](https://github.com/WhiskeySockets/Baileys). One background daemon per data directory owns the WhatsApp connection and SQLite writes.

## Get started

Requires **Node.js 24.18+ (24.x)** and **pnpm 10.24.0** (Linux tested; macOS unverified; no npm package published).

```sh
git clone https://github.com/gabrielMalonso/whatscli-next.git
cd whatscli-next
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm verify:build
node dist/src/cli.js help
```

Follow [Getting started](docs/user/getting-started.md) to pair an account. Select sessions with `--account NAME` or `--data-dir PATH` (or set `WHATSCLI_ACCOUNT`, `WHATSCLI_DATA_DIR`, `WHATSCLI_EXPECT_ACCOUNT`, `WHATSCLI_OUTPUT=compact`, and `WHATSCLI_MAX_TEXT` in the environment).

## What it does

- List, filter, and search locally stored chats and messages, with token-efficient `--output compact` and `--max-text`.
- Resolve international phone numbers and inspect contact identity evidence.
- Send text, quoted replies, documents, and individual contact cards with durable idempotency keys (`--key`).
- Download media and manage archive/read state with `--if-latest-incoming` guards.
- Check runtime status, diagnose recovery issues, back up SQLite, and enable opt-in local observability.

Every command writes one JSON object to stdout; diagnostics go to stderr. Local history is partial, command success does not prove delivery, uncertain sends are never retried automatically, and data is **not encrypted at rest**.

## Documentation

Browse the [documentation index](docs/README.md) or start with:

- [Getting started](docs/user/getting-started.md) — installation, pairing, env defaults, and data directories.
- [Agent quick reference](docs/user/agents.md) — compact workflows, guards, and safe retry rules.
- [JSON output](docs/user/output.md) — `full` vs `compact` contracts, `--max-text`, and error codes.
- [History and search](docs/user/history.md) — filters, pagination, edits, reactions, and deletions.
- [Runtime and recovery](docs/operations/runtime.md) — connection states, retries, shutdown, and limits.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for setup and checks, [AGENTS.md](AGENTS.md) for repository invariants, and [docs/internals/overview.md](docs/internals/overview.md) for architecture.

## License

[MIT](LICENSE).

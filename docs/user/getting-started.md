# Getting started

whatscli-next runs one WhatsApp account per data directory. A background daemon maintains the connection, and CLI commands exchange JSON over a private Unix socket.

## Install from source

Requires Git, **Node.js 24.18+ (24.x)**, and **pnpm 10.24.0**. Linux is tested; macOS uses the same Unix socket design but is unverified. No npm package is published.

```sh
git clone https://github.com/gabrielMalonso/whatscli-next.git
cd whatscli-next
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
pnpm verify:build
node dist/src/cli.js help
```

Baileys is pinned in `baileys.json` and `package.json`; keep the lockfile unchanged and leave install scripts disabled. `help`, `--help`, and `-h` (anywhere before `--`) return the JSON command reference with exit code `0`.

## Select a data directory

Default locations:

| Platform | Directory                                                          |
| -------- | ------------------------------------------------------------------ |
| Linux    | `$XDG_STATE_HOME/whatscli-next`, or `~/.local/state/whatscli-next` |
| macOS    | `~/Library/Application Support/whatscli-next`                      |

Select an account with flags or environment variables (CLI flags override env vars; never combine `--account` and `--data-dir`):

| Flag               | Env var                   | Purpose                                                                                           |
| ------------------ | ------------------------- | ------------------------------------------------------------------------------------------------- |
| `--account NAME`   | `WHATSCLI_ACCOUNT`        | Named directory under `accounts/<lowercase-name>` (1–32 ASCII alnum/`-`/`_`).                     |
| `--data-dir PATH`  | `WHATSCLI_DATA_DIR`       | Explicit private session directory.                                                               |
| `--expect-account` | `WHATSCLI_EXPECT_ACCOUNT` | Fail with `ACCOUNT_MISMATCH` if linked phone differs (ignored by env on `start`/`observability`). |
| `--max-text N`     | `WHATSCLI_MAX_TEXT`       | Truncate message/quote text to `N` chars (`textTruncated: true`).                                 |

Omitting both `--account` and `--data-dir` uses the default session. Each directory has its own credentials, SQLite store, request keys, and daemon.

Path requirements (see [Privacy](../operations/privacy.md)):

- Canonical path with no symlinks.
- Ancestors owned by your user or root, not group/world writable (root-owned sticky temp dirs allowed).
- Final directory owned by your user with `0700` permissions.
- Complete Unix socket path `<= 100` bytes.

Credentials, messages, QR images, logs, and backups are **not encrypted at rest**. Keep them private and out of Git.

## Pair your account

```sh
node dist/src/cli.js --account example start
node dist/src/cli.js --account example status
```

`start` returns once the control socket is listening; WhatsApp connects asynchronously.

- **QR pairing**: when `status.data.qrAvailable` is `true`, run `pair qr`. It writes a private PNG path to show the account owner (**WhatsApp → Linked devices → Link a device**). Request a new one if it expires.
- **Pairing code**: run `pair code --phone 12025550100` (owner's international digits) and enter the returned code in WhatsApp. If WhatsApp refuses the request (for example, rate limiting), `pair code` fails with `code: "UNKNOWN"` instead of returning a code; wait before retrying or use QR pairing.

After pairing, confirm `hasLinkedCredentials: true`, `connection: "open"`, and the returned account JID with the owner (do not rely on the SDK's raw `registered` flag).

If the phone takes this computer out later, [link the same account again](../operations/runtime.md#linking-the-account-again): its history stays.

## First local commands

```sh
node dist/src/cli.js --account example chats --limit 20
node dist/src/cli.js --account example status
```

Local history is always partial. Before sending, read the [agent quick reference](agents.md).

## Stop, offline mode, and upgrades

```sh
node dist/src/cli.js --account example stop
node dist/src/cli.js --account example start
```

- Stopping preserves credentials. Wait for `stop` to succeed and the recorded PID to exit before starting a new build; a timeout never kills the daemon.
- `start` with `alreadyRunning: true` returns the existing daemon without upgrading it. Compare `status.data.build.fingerprint` against the target build; see [builds and upgrades](../operations/release.md).
- Use `start --offline` for local inspection without network access, and `start --allow-jid EXACT_JID` to restrict operations to one exact JID; an empty value is refused, never read as no restriction. Changing mode or allowlist requires a normal stop first.
- For `systemd --user` supervision, use `start --foreground`; see [running under a supervisor](../operations/systemd.md).

# Builds and upgrades

Requires **Node.js 24.18+ (24.x)** and **pnpm 10.24.0** (no npm package published).

## Verify a build

```sh
pnpm lint && pnpm format:check && pnpm check && pnpm test && pnpm verify:build
```

`pnpm verify:build` recompiles source in memory and checks every file/byte in `dist/` (catching stale or unstamped output). `pnpm build` removes compiled files whose source is gone, and nothing else. Still use a fresh directory when upgrading, so that a running daemon keeps its own files.

## SDK updates that change a shape

`pnpm test` includes the [SDK shape fixtures](../internals/baileys.md#sdk-shape-fixtures): the pinned SDK produces messages, edits, receipts, history and app-state events from fictional input, and the snapshot of their shape is committed. When an SDK update changes a shape the CLI reads, CI fails, so the bot's update PR stays open and is never merged automatically. A person then runs `pnpm sdk:shapes`, reviews each changed line against the CLI branches that read it, fixes the CLI if needed, and commits `pnpm sdk:shapes --update` with the pin in a reviewed PR.

## Upgrade a running daemon

Merging to `main` never upgrades a daemon, including automated SDK update merges ([baileys.md](../internals/baileys.md#automated-update-and-merge)). A running daemon only changes when you follow these steps.

1. Record the running PID and account via `status`.
2. Run `stop` and confirm the old PID exits (never kill the process or start a second runtime on the same directory).
3. Start the new build from its path (`start` with `alreadyRunning: true` never upgrades an existing daemon).
4. Verify `status.data.build.fingerprint` matches the new build (fingerprint hashes `dist/src/*.js`; `null` = unstamped).
5. Confirm account, network mode, `--allow-jid`, and `connection: "open"`.

Changing `--offline` or `--allow-jid` also requires a normal `stop` and PID exit first.

## Package check (contributors)

```sh
mkdir -p .tmp && dir="$(mktemp -d "$PWD/.tmp/pkg.XXXXXX")"
pnpm --config.ignore-scripts=true pack --pack-destination "$dir"
tar -tzvf "$dir/whatscli-next-0.1.0.tgz"
```

Confirm the tarball contains only manifest, README/LICENSE/guides, `docs/**/*.md`, and `dist/src/*.js`/`.js.map` — no private state, tests, scripts, or secrets.

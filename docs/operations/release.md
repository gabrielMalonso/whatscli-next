# Builds and upgrades

Requires **Node.js 24.18+ (24.x)** and **pnpm 10.24.0** (no npm package published).

## Verify a build

```sh
pnpm lint && pnpm format:check && pnpm check && pnpm test && pnpm verify:build
```

`pnpm verify:build` recompiles source in memory and checks every file/byte in `dist/` (catching stale or unstamped output). `pnpm build` removes compiled files whose source is gone, and nothing else. Still use a fresh directory when upgrading, so that a running daemon keeps its own files.

## The bundle

`pnpm bundle` builds and writes `bundle/`: the CLI and the runtime in a few files that need only Node.js 24.18+ (24.x), with no `node_modules`. Copy the whole directory anywhere, and use `node cli.js` as `node dist/src/cli.js`.

| File                       | What it is                                                            |
| -------------------------- | --------------------------------------------------------------------- |
| `cli.js`                   | The CLI. `start` runs `daemon.js`, beside it, with the same Node.js   |
| `daemon.js`                | The runtime, with the SDK                                             |
| `diagnostics.js`           | What both use                                                         |
| `wasm/`                    | The WebAssembly of the SDK; without it the runtime does not start     |
| `package.json`             | The name, the version, and that the files are ES modules              |
| `THIRD_PARTY_LICENSES.txt` | The license and the notices of every package in it; keep it in a copy |

It is made from `dist/src`, so its `status.data.build.fingerprint` is that of the build. As there, the fingerprint covers the code of this repository, not the dependencies.

The command fails when a package that enters has no license, when the WebAssembly names a Rust crate that the notices do not, and when the code requires something that is neither installed nor in the list of `scripts/bundle.ts`. An SDK update can cause any of them: look at what is new before you list it. An optional import that is missing stays out in silence, and a new file in the bundle fails the test.

Rust adds its standard library to the WebAssembly, and the SDK does not list it. Its notices are in `scripts/rust-library-licenses.txt`, copied from Rust and from the crates it uses.

Every character that is not ASCII is written as an escape, such as `\u2014`: one alone makes Node.js keep two bytes for each of the 7 million characters of `daemon.js`. What the code says does not change. See [memory](runtime.md#memory).

CI starts, asks and stops a copy of the bundle, offline: on Linux for each change, and on macOS after a merge.

The [desktop app](../../apps/desktop/README.md#install-and-use) brings it inside, with a Node.js whose version and SHA-256 are in `apps/desktop/scripts/app-bundle.ts`. [Its versions](../../apps/desktop/docs/releasing.md) have a number of their own.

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

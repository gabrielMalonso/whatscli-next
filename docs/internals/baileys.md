# Owned Baileys dependency

SDK source, patches, tests, and compiled releases live in [gabrielMalonso/Baileys](https://github.com/gabrielMalonso/Baileys). `baileys.json` pins the exact source commit, release URL, and SHA-512 integrity; `package.json` and `pnpm-lock.yaml` pin the compiled tarball.

## Current pin

- **Version**: `7.2.0-gabriel.10f94d274fdf` (upstream `v7.2.0`, source commit `10f94d2`). `baileys.json` is the source of truth.
- **Fork model**: an upstream release tag plus one owned patch, rebuilt on each upstream upgrade. The patch adds:
  - the `app-state.update` event (`ChatAppStateAction` with sources `sync` and `local-echo`, and `AppStatePatchResponse`) and `chatModify(mod, jid, { requestId })`, which [read/unread tracking](read-unread.md) depends on;
  - skipping app-state `REMOVE` records;
  - an `isRealMessage` fix for encrypted edits.
- **7.2 behaviour the CLI relies on**: the SDK answers top-level `<status>` stanzas itself (receipt once decrypted, otherwise ack or nack); the auth key store implements optional `listIds` (new `message-secret` key type); a code-less `<stream:error>` closes with `408` (connection lost, auto-retried) instead of `500`; a refused `pair code` request fails instead of returning a code; decrypted edits arrive as `messages.update` with `editedMessage`, which the runtime strips so an edit is processed once; the SDK's own reconnect applies only with `autoConnect: false`, so it never doubles the daemon's retries.

## Verify or update

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm sdk:verify   # offline check of URL, lockfile resolution, and fork provenance
```

To pull the latest validated release manually:

```sh
pnpm sdk:update
pnpm install --frozen-lockfile --ignore-scripts
pnpm sdk:verify && pnpm lint && pnpm format:check && pnpm check && pnpm test && pnpm verify:build
```

`update-baileys.yml` automates this check against compiled releases in `gabrielMalonso/Baileys` (ordered by SDK `main` history, never downgrading).

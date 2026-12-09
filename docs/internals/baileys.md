# Owned Baileys dependency

SDK source, patches, tests, and compiled releases live in [gabrielMalonso/Baileys](https://github.com/gabrielMalonso/Baileys). `baileys.json` pins the exact source commit, release URL, and SHA-512 integrity; `package.json` and `pnpm-lock.yaml` pin the compiled tarball.

## Current pin

- **Version**: `7.2.0-gabriel.10f94d274fdf` (upstream `v7.2.0`, source commit `10f94d2`). `baileys.json` is the source of truth.
- **Fork model**: an upstream release tag plus one owned patch, rebuilt on each upstream upgrade. The patch adds:
  - the `app-state.update` event (`ChatAppStateAction` with sources `sync` and `local-echo`, and `AppStatePatchResponse`) and `chatModify(mod, jid, { requestId })`, which [read/unread tracking](read-unread.md) depends on;
  - skipping app-state `REMOVE` records;
  - an `isRealMessage` fix for encrypted edits.
- **7.2 behaviour the CLI relies on**: the SDK answers top-level `<status>` stanzas itself (receipt once decrypted, otherwise ack or nack); the auth key store implements optional `listIds` (new `message-secret` key type); a code-less `<stream:error>` closes with `408` (connection lost, auto-retried) instead of `500`; a refused `pair code` request fails instead of returning a code; decrypted edits arrive as `messages.update` with `editedMessage`, which the runtime strips so an edit is processed once (the CLI decrypts and validates the raw `secretEncryptedMessage` upsert itself, whose target key the socket has already rewritten into the account's perspective when another person sent it); the SDK's own reconnect applies only with `autoConnect: false`, so it never doubles the daemon's retries.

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

## Automated update and merge

`update-baileys.yml` runs daily and on each completion of the `CI` run on `automation/baileys-update`:

1. **Land** (`node scripts/baileys.ts land`): squash-merges the open bot PR via the API with `sha=<head>` only when:
   - it was opened by `github-actions[bot]` from `automation/baileys-update` into `main`;
   - every commit on it was authored and committed by `github-actions[bot]`;
   - it only modifies `baileys.json`, `package.json`, and `pnpm-lock.yaml`;
   - it is not behind `main`;
   - the newest dispatched `CI` run for that exact head passed both required jobs (`Owned Baileys package`, `Lint, format, types, tests and build`).

   Checks from a dispatched run do not count for branch protection, so the job reports those verified results as commit statuses before merging. Pending or missing CI waits. Anything else leaves the PR open and opens or edits one issue, `Owned Baileys update needs attention` (never duplicated); a later successful merge closes it.

2. **Prepare and publish** (daily only): pins the newest validated release, force-updates the bot branch on top of `main`, and dispatches `CI` on it. A rebuilt head also heals an out-of-date or conflicting PR.

The daily land step runs first, so a green PR is merged even if its CI completion did not trigger the workflow. Land uses only the workflow token (no PAT, no auto-merge setting).

**No deploy.** Land runs on a GitHub-hosted runner from trusted `main`. It installs nothing, never checks out PR code, and only calls the GitHub API. A merge made with the workflow token triggers no workflow. Running daemons keep their release worktrees until you upgrade them by hand ([release.md](../operations/release.md)). `test/baileys-land.test.ts` enforces this.

Rehearse against the live repository without changing anything:

```sh
node scripts/baileys.ts land --dry-run   # reads real state, prints what it would do
```

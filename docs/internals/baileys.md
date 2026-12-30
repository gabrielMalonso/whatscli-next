# Owned Baileys dependency

SDK source, patches, tests, and compiled releases live in [gabrielMalonso/Baileys](https://github.com/gabrielMalonso/Baileys). `baileys.json` pins the exact source commit, release URL, and SHA-512 integrity; `package.json` and `pnpm-lock.yaml` pin the compiled tarball.

## Current pin

- **Fork model**: an upstream release tag plus a few seams in its core and one owned folder, described in the fork's [OWNED_SDK.md](https://github.com/gabrielMalonso/Baileys/blob/main/OWNED_SDK.md). The seams the CLI uses:
  - `config.onAppState(notice)`: each saved app-state page (`sync`) and the raw reply to each own patch (`patch-response`), which [read/unread tracking](read-unread.md) depends on;
  - `sock.appPatches(patches)`: several changes of one collection in one request, with no sync before it. It says when WhatsApp took nothing of them ([how changes wait](overview.md#how-changes-wait));
  - retired app-state records (`REMOVE`) no longer replace the newer action;
  - an `isRealMessage` fix for encrypted edits;
  - `sendMessage(jid, content, { additionalAttributes })` passing those attributes to the `<message>` stanza, as `relayMessage` already did. The CLI uses it for `peer_recipient_pn` on proven-route sends; the SDK holds no rule about it. Rebuilding `sendMessage` from `generateWAMessage` and `relayMessage` in the CLI would have copied its generation options and every test's fake socket.
- **Stanza of a proven-route send**: `<message id to=<LID> type peer_recipient_pn=<PN>>` with one `<participants>` holding the `<to>` nodes for the recipient's devices (the message) and the account's own devices (`deviceSentMessage` with `destinationJid=<LID>`, no PN inside, as in WhatsApp Web). The attribute is outside the ciphertext, so encryption and fan-out are unchanged. Retries of the CLI's own sends never happen (outgoing content is withheld), so no resent stanza needs it.
- **7.2 behaviour the CLI relies on**: the SDK answers top-level `<status>` stanzas itself (receipt once decrypted, otherwise ack or nack); the auth key store implements optional `listIds` (new `message-secret` key type); a code-less `<stream:error>` closes with `408` (connection lost, auto-retried) instead of `500`; a refused `pair code` request fails instead of returning a code; decrypted edits arrive as `messages.update` with `editedMessage`, which the runtime strips so an edit is processed once (the CLI decrypts and validates the raw `secretEncryptedMessage` upsert itself, whose target key the socket has already rewritten into the account's perspective when another person sent it); the SDK's own reconnect applies only with `autoConnect: false`, so it never doubles the daemon's retries.
- **7.3 behaviour the CLI relies on**: a message the phone sends back for a placeholder arrives in its own `messages.upsert`, with a `requestId`, before the phone's response; both used to share one event, and the CLI reads each message on its own either way. When the phone answers late, the SDK turns a missing `key.participant` into `""`, so the CLI takes a group author from the message when the key's is empty. Mutations in `sync` notices carry `operation`, always `SET`, because the fork leaves a `REMOVE` out. A contact removed on another device arrives as `contacts.update` with `name: undefined`, which the CLI ignores, so it keeps the last observed name.

## Layers

The [approved design](../decisions.md#sdk-and-fork-maintenance) has four layers:

| Layer       | Where                                                         | If it broke here, look at                                                                  |
| ----------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1. Core     | Baileys as released                                           | `sdk-shapes` changed: compare the two upstream releases, then the CLI branch on that field |
| 2. Seams    | a few core lines that only call our code or widen a condition | the patch does not apply: upstream moved a line a seam sits on                             |
| 3. Appendix | `src/Owned/` and `src/__tests__/Owned/` in the fork           | the patch applies but the fork's seam tests fail: the core calls our code differently      |
| 4. Logic    | this repository                                               | `sdk-shapes` is unchanged but another CLI test fails: our own handling                     |

Logic in the CLI:

- **App-state evidence** (`src/app-state.ts`, `observeAppState`, `sendChanges` and `sendChatPatch` in `src/runtime-app-state.ts`): notices are raw SDK data, so two pure projections decide what may be stored. `chatAppStateAction` is the allowlist (chat, action, times, message keys); `patchResponse` turns the raw reply into `version-matched`, `response-received` or nothing. A patch is matched to its command by the identity of the patch object, never by content.
- **An SDK that resolves is not enough**: without a usable reply (none, or one carrying an error) the command stays `uncertain`, and an archive, read or pin is [tried again](overview.md#how-changes-wait).
- **Whether a number has WhatsApp** (`src/phone-check.ts`): the query of the SDK's `onWhatsApp`, sent with `executeUSyncQuery` and a parser that keeps the `type` of `<contact>`. The SDK keeps only `in`, so there a "no" and an answer that never came are the same empty list. `out` gives a reason of its own and authorizes nothing. **Not proven with a real account yet**: that a number without WhatsApp comes as one user with `out` and its JID.
- **Favorite stickers** (`src/favorite-read.ts`): [how a whole collection is read](#favorite-stickers).
- **A sticker from the phone** (`src/sticker-links.ts`): [how it is asked for](#a-sticker-from-the-phone).
- **Encrypted edits** (`src/message-edits.ts`): `messageSecretCrypto.decryptAddon` with the `Message Edit` use case, once per author pair. The higher-level `decryptMessageAddon` is not used: it is asynchronous, resolves authors by itself and enforces an edit window, so it would change which edits apply.
- **Archive and read ranges** (`src/store-ranges.ts`): both are ready `SyncActionMessageRange` objects. The SDK checks and normalizes only a message list, so the CLI refuses a missing timestamp or group author and normalizes `participant` itself. See [read/unread](read-unread.md).

### Favorite stickers

The reading of a whole collection uses the SDK's own `applyAppStatePage`, imported from `baileys/lib/Utils/app-state.js` because the package does not export it, with the MACs verified, which the SDK leaves off by default.

- **A declared hash can be wrong.** Each change carries the hash of the collection that its writer had (`snapshotMac`). On 2026-12-29, in a real account, a snapshot of 1,480 records agreed, and so did 49 of the 50 changes after it. One in the middle did not, a mark of read written by the phone, and those after it agreed again with it included. No record was missing: the declared hash was wrong. So a hash that does not agree is not proof that something is missing.
- **What `verification: false` turns off**: everything, also the MACs of values and indexes. It is used only after the strict call failed with `LTHashMismatchError`, and for that change or snapshot alone.
- **In a change that hash is compared last** (tried with the pinned core): the MAC of the change, the version in sequence, and the MACs of each value and index passed already, so nothing is lost by going on. Only for a first change without a snapshot the core skips the sequence; that proves nothing until a later hash agrees.
- **The core drops what it does not know**: it gives each action back in its own form, without `audio`, which is the [sound of a sticker](storage.md#sounds-of-stickers). `decodeSyncdMutations` of the same SDK keeps it, and reads the same records after the check. An ID can have several keys, so it is tried with each one (`getAppStateSyncKeyVersionIds`).
- **In a snapshot it is compared first**, and would hide a record that does not open. `checkRecords` checks them all with `decodeSyncdSnapshot`, which leaves out in silence each one that fails: the count tells.

An update of the SDK that changes this order fails `sticker-lists` › "a change that declares a wrong hash does not hide the favorites, and a missing record still does", for a change without its records or a snapshot with one that does not open.

### A sticker from the phone

`sticker-links.ts` asks the account's phone to send a sticker up again, with the socket's own `sendPeerDataOperationMessage`: `UPLOAD_STICKER`, with one `requestStickerReupload: {fileSha256}` for each. It goes to the phone alone (`category="peer"`), and its return is the ID of the request.

- **The answer** is a `peerDataOperationRequestResponseMessage` with that ID in `stanzaId`, and one result for each sticker: `mediaUploadResult` and a `stickerMessage` with the new link. `processMessage` of the pinned SDK handles only the results of a placeholder and drops these, but it emits the whole message in `messages.upsert` first. `recordChatEvents` takes it out there, before it is stored or announced: it is no message of a conversation.
- **What is trusted**: only an answer with `fromMe`, which the SDK sets for the account's own devices. A new link is kept only for a sticker that was asked for, and its file must be [proven](storage.md#the-file-of-a-favorite) to be that of the record.
- **Proven with the pinned SDK, offline**: that the request leaves for the phone and opens there, and that the answer arrives whole (`sdk-shapes` › `sticker-reupload`).
- **Not proven, because only a real phone can tell**: that the phone answers this request at all; that `fileSha256` is base64, as in the index of the app state (the protobuf only says text); that the results are one for each sticker; and how many of the old stickers the phone still has.
- **Checking it** in totals alone: `events --kind stickers --tail 100`. Each request leaves a `phone` entry: `asked`, `found` (with a new link), `answered` (`yes`, `part` when not every sticker had a result, `no`, or `not-sent` when the SDK refused the request) and `results`, by WhatsApp's names (`SUCCESS`, `NOT_FOUND`, `GENERAL_ERROR`, `DECRYPTION_ERROR`). One that came after its time has `late: true`. If the first requests are answered with no `SUCCESS`, suspect the form of `fileSha256`: correct it and raise `FORM`, and each sticker is asked for once more.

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

If `pnpm test` fails in `sdk-shapes`, the new SDK emits a different shape; follow [SDK shape fixtures](#sdk-shape-fixtures) before merging.

`update-baileys.yml` automates this check against compiled releases in `gabrielMalonso/Baileys` (ordered by SDK `main` history, never downgrading).

## Automated update and merge

`update-baileys.yml` runs daily and on each completion of the `CI` run on `automation/baileys-update`:

1. **Land** (`node scripts/baileys.ts land`): squash-merges the open bot PR via the API with `sha=<head>` only when:
   - it was opened by `github-actions[bot]` from `automation/baileys-update` into `main`;
   - every commit on it was authored and committed by `github-actions[bot]`;
   - it only modifies `baileys.json`, `package.json`, and `pnpm-lock.yaml`;
   - it is not behind `main`;
   - the newest dispatched `CI` run for that exact head passed the required jobs (`Owned Baileys package`, `Lint, format, types, tests and build`, `All checks`).

   The tests job includes the [SDK shape fixtures](#sdk-shape-fixtures), so an SDK that changes a shape the CLI reads keeps the PR red and open; `land` needs no extra rule.

   Checks from a dispatched run do not count for branch protection, so the job reports those verified results as commit statuses before merging. Pending or missing CI waits. Anything else leaves the PR open and opens or edits one issue, `Owned Baileys update needs attention` (never duplicated); a later successful merge closes it.

2. **Prepare and publish** (daily only): pins the newest validated release, force-updates the bot branch on top of `main`, and dispatches `CI` on it. A rebuilt head also heals an out-of-date or conflicting PR. It refuses to touch the branch when its last commit was not both authored and committed by `github-actions[bot]`, so a person's added, amended or rebased commit is kept. When `main` already pins the newest release, nothing is rebuilt: close a leftover bot PR and its attention issue by hand.

The daily land step runs first, so a green PR is merged even if its CI completion did not trigger the workflow. Land uses only the workflow token (no PAT, no auto-merge setting).

**No deploy.** Land runs on a GitHub-hosted runner from trusted `main`. It installs nothing, never checks out PR code, and only calls the GitHub API. A merge made with the workflow token triggers no workflow. Running daemons keep their release worktrees until you upgrade them by hand ([release.md](../operations/release.md)). `test/baileys-land.test.ts` enforces this.

Rehearse against the live repository without changing anything:

```sh
node scripts/baileys.ts land --dry-run   # reads real state, prints what it would do
```

## SDK shape fixtures

Most tests build SDK objects by hand, so they keep passing when the SDK changes what it emits. [#79](https://github.com/gabrielMalonso/whatscli-next/pull/79) (7.2 rewrote a decrypted edit's target key into the account's perspective) and [#85](https://github.com/gabrielMalonso/whatscli-next/pull/85) (a decoded late placeholder resend reads `messageStubType` as `null` from its prototype) both slipped through that way.

`test/sdk-shapes.test.ts` makes the pinned SDK produce its own objects instead:

- **How fixtures are made** (`test/sdk-shapes/harness.ts`, `fixtures.ts`): a real `makeWASocket` with the runtime's options, offline. Its transport is a fake server, time is mocked and every identity is fictional. Fictional peer devices encrypt real Signal messages to it with libsignal. The socket decrypts and processes each stanza with its own code and emits the events the runtime subscribes to.
- **Check 1, shape**: each fixture's events, serialized by `shape.ts`, must equal `test/sdk-shapes/snapshot.json`. A line `path = value` is an own property (an own `undefined` is kept); `path ~ value` is a field the CLI branches on that resolves from a protobuf prototype. Protobuf classes are named (`WebMessageInfo {}`), `Long` and byte fields are typed, and SDK-generated random IDs become `<sdk-id-N>`.
- **Check 2, CLI**: the CLI runtime ingests the same live objects, and the test asserts its public projection: text, edits, deletions, reactions, availability, chat state, mappings and request evidence.

| Fixture                                                                | What the SDK produces from it                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inbound-lid-text`, `inbound-pn-text`, `inbound-group-lid-participant` | LID and PN addressing with `remoteJidAlt` / `participantAlt` and `addressingMode`                                                                                                                                                                                                               |
| `plain-edit`, `encrypted-edit`                                         | the edit protocol message; the decrypted `secretEncryptedMessage` with its rewritten `targetMessageKey` (#79)                                                                                                                                                                                   |
| `revoke`, `reaction`                                                   | revoke stub; reactions to Ana's and to the account's message, with keys rewritten by `cleanMessage`                                                                                                                                                                                             |
| `ciphertext-then-retry`                                                | the `CIPHERTEXT` stub after a lost session, then the retried content                                                                                                                                                                                                                            |
| `placeholder-resend`, `placeholder-resend-late`                        | the live resend (plain object) and the late one (decoded `WebMessageInfo`, #85)                                                                                                                                                                                                                 |
| `view-once-unavailable`                                                | the notice of a message to be seen once, whose content only the phone gets: `key.isViewOnce`, without a stub or content                                                                                                                                                                         |
| `sticker-reupload`                                                     | the request to the account's phone, as the phone opens it, and its whole answer in `messages.upsert`, whose result the SDK itself drops                                                                                                                                                         |
| `history-sync`                                                         | decoded history protos: chats with `pnJid` / `lidJid`, `archived`, own message status, PN-LID mappings; the explicit completion status                                                                                                                                                          |
| `app-state-sync`, `app-state-local-echo`                               | archive, mark-read, unarchive and `pnForLidChatAction` patches from another device; the pages the fork announces (`onAppState`) before the chat events; for the CLI's own patches (archive and mark-read, each with a ready range, in one request), each patch object with the raw server reply |
| `send-receipts`                                                        | `sendMessage`'s return value and relayed stanza (`peer_recipient_pn`, participants) for a proven-route LID send, then delivery and read receipts                                                                                                                                                |
| `own-reaction`                                                         | reactions, a removal and group reactions sent by the account, each decrypted on a fictional phone, with the target key its own `cleanMessage` produces; a PN target sent to the LID shows why that route is refused                                                                             |
| `own-device-read`                                                      | the account's own device reading an incoming LID 1:1 and group message (`read-self` receipts; in a group the reader is `participant`)                                                                                                                                                           |

**When the snapshot changes** (usually an SDK-update PR, red on `Lint, format, types, tests and build`):

1. Check out the update, install, and run `pnpm sdk:shapes`. It prints a summary to stdout and the changed lines to stderr, by fixture (`-` committed, `+` new).
2. For each changed line, find the CLI code that reads that field (`src/store-classify.ts`, `src/message-edits.ts`, `src/store.ts` and its parts (`src/store-*.ts`), `src/app-state.ts`, `src/runtime.ts` and its parts (`src/runtime-*.ts`)) and decide whether its branch still holds. Check 2 often fails too and points at the branch.
3. Fix the CLI if needed, then run `pnpm sdk:shapes --update` and commit the snapshot with the pin and the fix in a PR a person reviews. The bot's PR may change only the pin files, so it never carries a snapshot update and never lands a shape change by itself. After merging yours, close the bot's PR and the attention issue: the update run has nothing left to rebuild.

Adding a fixture: add a scenario to `fixtures.ts` and its CLI check to `ingestion` in `test/sdk-shapes.test.ts`, then run `pnpm sdk:shapes --update`. The test fails if a fixture has no CLI check or a snapshot entry has no fixture.

**Gaps.** These parts are modeled, not produced by the SDK, and a change there goes unnoticed:

- The wire attributes the server adds (`sender_pn`, `sender_lid`, `participant_pn`, `addressing_mode`, `edit`, `category="peer"`, receipt senders) and the server's IQ replies. They follow the protocol as the pinned SDK parses it.
- The encrypted-edit envelope. The SDK only decrypts edits, so the test encrypts one with the SDK's own primitives.
- The `pnForLidChatAction` patch. `chatModify` has no `mod` for it (the public `appPatch` encodes any `syncAction`, but the CLI never emits this one), so the patch's index, collection and version are modeled.
- Not covered: the noise handshake and pairing, media and external-blob history or app-state snapshots, and a real network's timing. A send's server `<ack>` emits no SDK event at all unless it carries an error. The runtime listens to the socket's `CB:ack,class:message` instead (`runtime-chat-events.ts`), and `test/react.test.ts` plays that frame; a delivery receipt, which `send-receipts` covers, also counts.
- The runtime keeps the SDK default `appStateMacVerification` (patch and snapshot MACs not verified), as in production, and the journal does not record it.

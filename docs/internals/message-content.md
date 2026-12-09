# Message content and observations

Implementation notes for contributors. See [sending](../user/sending.md) and [history](../user/history.md) for user-facing behavior.

## Contact-card encoding (`contact-card.ts`)

- Generates deterministic vCard 3.0 bytes: LF-separated unfolded lines (no trailing newline), `N:;NAME;;;`, `FN:NAME`, `TEL;type=CELL;waid=DIGITS:PHONE` (escaping `\`, `,`, `;` in names).
- Changing these bytes changes the persisted intent hash (`KEY_CONFLICT` on replay of older keys).
- Incoming card projection unfolds plain `FN`/`TEL` lines and leaves malformed/unsupported encodings incomplete. Card content never feeds identity mappings or verification.

## Edit projection (`message-edits.ts`, `store.ts`)

- Supports both legacy protocol edits and authenticated `secretEncryptedMessage` edits (preserving the original `messageSecret` across replacements and restoring protobuf base64 fields before decryption).
- Validates the edit target against account-relative conversation, direction, and author. A target may arrive in the sender's perspective (`fromMe: true`: plain live edits, our own linked-device edits, encrypted edits stored before Baileys 7.2) or in the account's perspective (`fromMe: false`, author in `participant` for groups: history-sync edits from other authors, and every inbound encrypted edit since 7.2, whose socket `cleanMessage` rewrites the target key before `messages.upsert`). Either way it resolves only to the envelope author's own message in the envelope's chat, and decryption binds that author.
- Startup repair (`Store.repairEncryptedEditTargets`, run once per data directory by `createRuntime`, also with `--offline`): before that 7.2 fix, every inbound encrypted edit whose target the socket had rewritten to `fromMe: false` was rejected as `inconsistent-target`, so its envelope stayed visible as a separate `secretEncryptedMessage` row and the original kept its old text. The repair replays exactly those stored envelopes (inbound, encrypted, account-perspective target, not yet resolved) through the live edit path, so the same author/chat bindings and decryption apply. Applied edits emit `message-edited`; edits that still cannot apply keep their envelope and emit `message-edit-unavailable` again (a missing original becomes pending, as for a live edit). A summary `message-edits-repaired` event (`{repaired, unresolved}`) follows when there was any candidate. The whole pass and its completion marker (`values_store` category `store-repair`, id `encrypted-edit-targets`) commit in one transaction: a crash leaves nothing half-applied and the next start reruns it; after completion it never runs again. A failure rolls back, emits `message-edits-repair-failed` (no details) and does not block the connection. It never connects, sends, reads, changes chat activity or records identity evidence (rewriting an edited body, live or repaired, does not re-observe the original key's PN/LID pair).
- Strips lossy derived SDK edit bodies before buffering so they cannot overwrite original secrets/timestamps or bypass target validation.
- Resolved edit envelopes are hidden from `messages`/`search`. Plain edit envelopes whose original is missing stand in for the original with `editOf` until the original arrives; encrypted edits stay opaque until original + secret arrive.

## Revocation validation (`store.ts`)

- Validates sender-relative revoke targets against account-relative envelopes. Admin revocations in groups require the original participant; own group echoes preserve single-author identity; inbound direct targets accept self PN/LID only via authenticated self identities.
- Derived `REVOKE` updates require a consistent raw notification; lossy SDK projections cannot authorize cross-direction deletion.
- Explicit `REVOKE` stubs and protocol revocations update body redaction, `message_text`, tombstones, and journals in one transaction.

## Activity derivation

- Computes the max safe positive timestamp (seconds) from `conversationTimestamp`, `lastMsgTimestamp`, `lastMessageRecvTimestamp`, embedded chat message, or independently observed `messageTimestamp` (ties break lexically by source name; missing/invalid yields `{timestamp: null, source: null}`).
- Excludes receive times tied to known failed `CIPHERTEXT` replays during history sync. Local observation time (`observedAt`) never substitutes for message activity.

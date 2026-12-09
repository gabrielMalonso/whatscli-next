# Message content and observations

Implementation notes for contributors. See [sending](../user/sending.md) and [history](../user/history.md) for user-facing behavior.

## Contact-card encoding (`contact-card.ts`)

- Generates deterministic vCard 3.0 bytes: LF-separated unfolded lines (no trailing newline), `N:;NAME;;;`, `FN:NAME`, `TEL;type=CELL;waid=DIGITS:PHONE` (escaping `\`, `,`, `;` in names).
- Changing these bytes changes the persisted intent hash (`KEY_CONFLICT` on replay of older keys).
- Incoming card projection unfolds plain `FN`/`TEL` lines and leaves malformed/unsupported encodings incomplete. Card content never feeds identity mappings or verification.

## Edit projection (`message-edits.ts`, `store.ts`)

- Supports both legacy protocol edits and authenticated `secretEncryptedMessage` edits (preserving the original `messageSecret` across replacements and restoring protobuf base64 fields before decryption).
- Validates the edit target against account-relative conversation, direction, and author. A target may arrive in the sender's perspective (`fromMe: true`: plain live edits, our own linked-device edits, encrypted edits stored before Baileys 7.2) or in the account's perspective (`fromMe: false`, author in `participant` for groups: history-sync edits from other authors, and every inbound encrypted edit since 7.2, whose socket `cleanMessage` rewrites the target key before `messages.upsert`). Either way it resolves only to the envelope author's own message in the envelope's chat, and decryption binds that author.
- Strips lossy derived SDK edit bodies before buffering so they cannot overwrite original secrets/timestamps or bypass target validation.
- Resolved edit envelopes are hidden from `messages`/`search`. Plain edit envelopes whose original is missing stand in for the original with `editOf` until the original arrives; encrypted edits stay opaque until original + secret arrive.

## Revocation validation (`store.ts`)

- Validates sender-relative revoke targets against account-relative envelopes. Admin revocations in groups require the original participant; own group echoes preserve single-author identity; inbound direct targets accept self PN/LID only via authenticated self identities.
- Derived `REVOKE` updates require a consistent raw notification; lossy SDK projections cannot authorize cross-direction deletion.
- Explicit `REVOKE` stubs and protocol revocations update body redaction, `message_text`, tombstones, and journals in one transaction.

## Activity derivation

- Computes the max safe positive timestamp (seconds) from `conversationTimestamp`, `lastMsgTimestamp`, `lastMessageRecvTimestamp`, embedded chat message, or independently observed `messageTimestamp` (ties break lexically by source name; missing/invalid yields `{timestamp: null, source: null}`).
- Excludes receive times tied to known failed `CIPHERTEXT` replays during history sync. Local observation time (`observedAt`) never substitutes for message activity.

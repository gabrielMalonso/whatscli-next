# Sending, replies, media, and evidence

Every send requires a stable `--key`. Intents and generated `messageId`s commit to SQLite **before** calling Baileys.

```sh
node dist/src/cli.js send --jid '12025550101@s.whatsapp.net' --key 'msg-001' --text 'Hello' --wait-ack-ms 5000
node dist/src/cli.js send --jid '123450001@lid' --key 'reply-001' --text 'Reply' --quote-id 'ORIG_ID' --quote-from-me false --wait-ack-ms 5000
node dist/src/cli.js send-file --jid '12025550101@s.whatsapp.net' --key 'file-001' --file ./doc.pdf --mime application/pdf --caption 'Doc' --wait-ack-ms 5000
node dist/src/cli.js send-contact --jid '12025550101@s.whatsapp.net' --key 'card-001' --name 'Example' --phone '+12025550103' --wait-ack-ms 5000
node dist/src/cli.js request --key 'msg-001'
node dist/src/cli.js download --jid '12025550101@s.whatsapp.net' --id 'MSG_ID' --out ./file.pdf
```

## Durable keys, evidence, and retries

| Field                                     | Meaning                                                                |
| ----------------------------------------- | ---------------------------------------------------------------------- |
| `ok: true`                                | Command processed (not delivery)                                       |
| `attempt: "sdk-returned"` / `"uncertain"` | Baileys returned vs unknown completion (`errorObserved` may be `true`) |
| `acceptance: "server-ack"`                | Matching server ack observed                                           |
| `delivery: "delivered"` / `read: "read"`  | Matching delivery/read receipt observed (missing stays `"unknown"`)    |

- **Replay**: reusing the exact `--key` with identical args returns the stored record without re-sending (even offline or after restart). Changing any argument fails with `KEY_CONFLICT`.
- **Timeouts/errors**: never cancel runtime work and never authorize a new `--key`. Inspect `request --key ORIGINAL_KEY`. Outgoing retry cache is disabled so Baileys cannot silently resend.
- **`--wait-ack-ms MS`** (`0`–`30000`, recommended `5000`): waits for `server-ack` or error without resending; not part of the intent. Adds `wait: {requestedMs, waitedMs, outcome: "accepted"|"error"|"timeout"|"interrupted"}`.

## Quoted replies (`send --quote-id`)

- Pass `--quote-id ID --quote-from-me true|false` (add `--quote-participant JID` for groups, even for own messages). Text-only replies; same exact stored conversation only.
- Target must have nonempty observed text or caption (`<= 64 KiB` UTF-8). Deleted, empty, audio/sticker/card, own-LID, or cross-chat PN→LID routed targets fail with `PRECONDITION_FAILED`.

## Files, contact cards, routes, and downloads

- **`send-file`**: sent as WhatsApp document preserving filename; default MIME `application/octet-stream`; limit 64 MiB. Size/SHA-256 manifest committed before send.
- **`send-contact`**: one explicit vCard (`--phone` `+` + 8–15 digits; `--name` nonblank `<= 256` UTF-8 bytes). Never verifies membership or creates identity mappings.
- **Direct PN routes**: new PN sends query USync for a canonical LID (`route.status: "proven"` routes to LID and records `baileys.executeUSyncQuery/lid` identity evidence; `"unproven"` stays on PN). Authorization and `--allow-jid` always check the original PN. The sent message is stored under `route.jid`, not the PN.
- **Other devices learn the PN**: a `proven` send carries `peer_recipient_pn=<the PN you named>` on the stanza, as WhatsApp Web does, so WhatsApp Web and the phone show the number on the LID conversation instead of "unknown user". Only `send`, `send-file` and `send-contact` with a `proven` route carry it: an `unproven` route, a direct send to a LID and a group send name no PN. A conversation already shown as unknown gets the number on the next proven send to that PN. Nothing in the output changes ([decision](../decisions.md#identity-and-lid)).
- **Conversation after a proven route**: the first `server-ack` for that message establishes the `route.jid` conversation locally, so `chat`, `read`, `unread`, `archive`, and `unarchive` accept `--jid <route.jid>`. Its `unread` stays `null`, and so does `archived` unless `unarchiveChats` is enabled, in which case that acknowledged send makes it `false` with `archivedBasis.source: "own-send"` ([archive answer](chat-state.md#archive-answer)); `chat` shows `existence: {source: "send-route-server-ack", key, messageId, routeFrom, routeSource, establishedAt}` until an SDK observation establishes the conversation independently. Nothing is established without the ack, when the PN/LID pair is already in `conflict`, or again after an observed `chats.delete`; marks are refused while existence rests on a pair that later becomes conflicting. Under `--allow-jid PN`, the LID stays unauthorized, and such a conversation is not a direct send target (keep sending to the PN). See [chat state](chat-state.md#after-a-proven-route-send) for what to mark.
- **`download`**: add `--from-me` / `--participant` if ambiguous. Writes `0600` (max 64 MiB), never overwrites (`PRECONDITION_FAILED`, `details.reason: "output-exists"`), preserves partial file on failure. For orphan edits, pass the envelope ID. Video notes (`ptvMessage`) download only while the server still has the file: unlike other media, the SDK cannot ask the phone to upload an expired one again; animated stickers (`lottieStickerMessage`) show `media` but cannot be downloaded (`PRECONDITION_FAILED`).

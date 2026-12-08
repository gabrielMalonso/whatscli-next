# Sending messages and media

Always supply a stable `--key` before sending; see [command results and retry rules](evidence.md) and [quoted replies](quoted-replies.md).

```sh
node dist/src/cli.js --output compact send \
  --jid '12025550101@s.whatsapp.net' --key 'example-message-001' \
  --text 'A fictional example message.' --wait-ack-ms 5000

node dist/src/cli.js --output compact send-file \
  --jid '12025550101@s.whatsapp.net' --key 'example-file-001' \
  --file ./example.txt --mime text/plain --caption 'Fictional attachment' --wait-ack-ms 5000

node dist/src/cli.js --output compact send-contact \
  --jid '12025550101@s.whatsapp.net' --key 'example-card-001' \
  --name 'Fictional Contact' --phone '+12025550103' --wait-ack-ms 5000
```

## Waiting for server acceptance (`--wait-ack-ms`)

By default, sends return as soon as Baileys returns (`attempt: "sdk-returned"`), before server acceptance arrives. Pass `--wait-ack-ms MS` (`0`–`30000`; recommended `5000` for agents) to wait for matching acceptance or error evidence instead of sleeping and polling:

- Never resends or calls the SDK again. Not part of the intent (changing it on replay never causes `KEY_CONFLICT`).
- Adds `data.wait: {requestedMs, waitedMs, outcome}`:
  - `accepted`: server acceptance observed (delivery/read may still be `unknown`).
  - `error`: SDK failure or error receipt observed (do not resend with a new key).
  - `timeout`: window elapsed without acceptance — not a failure; check `request --key` later.
  - `interrupted`: connection closed or runtime stopped during the wait.

## Files (`send-file`) and contact cards (`send-contact`)

- **Files**: sent as WhatsApp documents preserving filename; default MIME `application/octet-stream`; limit 64 MiB. Size, SHA-256, arguments, and message ID are persisted before invocation; key replay keeps the original manifest even if the file changes.
- **Contact cards**: one explicit vCard per call (`--phone` must be `+` + 8–15 digits, nonzero start; `--name` nonblank, `<= 256` UTF-8 bytes, no control/line-separator chars). Sets `waid` to the phone digits so recipients can open a chat, but never verifies membership or creates identity mappings.

## Direct PN routes and receipts

New direct PN sends run a per-request USync LID lookup (`route: {status, jid, source, observedAt, limit}`):

- `proven`: unambiguous canonical LID with no conflict; actual destination is that LID (`limit: "server-association-at-query-time"`). Also records PN→LID identity evidence (`source: "baileys.executeUSyncQuery/lid"`). The message is stored under the LID; `messages --jid PN` stays empty and points to it via `linkedPeer`.
- `unproven`: lookup failed, ambiguous, or conflicted; destination stays the exact original PN.
- Authorization and `--allow-jid` always check the original requested PN. Groups, explicit LIDs, and key replays skip the lookup. Receipts must match the recorded destination, message ID, and `fromMe: true`.

## Download media (`download`)

```sh
node dist/src/cli.js download \
  --jid '12025550101@s.whatsapp.net' --id 'EXAMPLE_MESSAGE_ID' --out ./example-download.pdf
```

Add `--from-me true|false` and `--participant EXACT_JID` if the message ID is ambiguous. Writes a `0600` file (max 64 MiB), never overwrites existing files, preserves partial output on failure, and returns byte count and SHA-256. For an edit standing in for a missing original, pass the envelope ID (passing the missing original ID fails with `PRECONDITION_FAILED` listing `details.edits`).

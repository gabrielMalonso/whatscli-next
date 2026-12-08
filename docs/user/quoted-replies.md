# Quoted replies

`send` can reply to one explicitly selected, currently eligible message in the **same exact stored conversation**:

```sh
node dist/src/cli.js send --jid '123450001@lid' --key 'example-reply-001' \
  --text 'A fictional reply.' --quote-id 'EXAMPLE_MESSAGE_ID' --quote-from-me false

node dist/src/cli.js send --jid '120363000000000001@g.us' --key 'example-reply-002' \
  --text 'Another fictional reply.' --quote-id 'EXAMPLE_GROUP_MESSAGE_ID' \
  --quote-from-me false --quote-participant '123450001@lid'
```

## Selector rules

- Read `id`, `fromMe`, and `participant` from `messages`. `--quote-from-me` is required whenever `--quote-id` is set.
- **Groups**: `--quote-participant` is required (even for own messages) and must match the stored key.
- **Direct chats**: `--quote-participant` may be omitted when selection is unique.
- Over the Unix socket / JSONL probe, pass `quote: {id, fromMe, participant?}` (the outer `id` is RPC correlation only).
- Outgoing replies are text-only (files and contact cards cannot quote).

## Eligibility and limits

- Target must have nonempty observed text (`conversation`/`extendedTextMessage`) or an image/video/document caption, `<= 64 KiB` UTF-8. Audio, stickers, cards, deleted/withheld messages, and empty targets are refused (`PRECONDITION_FAILED`).
- **Own quotes** require a known canonical PN account author matching the stored participant; own LID quotes are refused due to Baileys `7.0.0-rc14` limits.
- **PN→LID routing**: if USync selects a different LID destination for a PN quoted send, the command refuses before intent/invocation to avoid cross-chat `contextInfo.remoteJid` corruption. Quote the message in its exact LID chat instead.

## Intent and errors

- The target is validated before route lookup and re-checked afterward. The committed intent stores both the `operation.quote` selector and a safe `quote` snapshot (`reference`, `author`, `contentType`, `text` — no media/thumbnails/nested quotes) before the single SDK call.
- Exact-key replay returns the original record even if the target is later edited or deleted. Changing any quote field on an existing key returns `KEY_CONFLICT`.
- Malformed selectors return `INVALID_ARGUMENT`; missing/deleted/ambiguous/unsupported targets or routes return `PRECONDITION_FAILED`.

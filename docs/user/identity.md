# Recipients and contact identity

Address recipients only by an **exact observed JID** or a **confirmed PN JID** returned by `resolve`. Never address or authorize by display name, LID digits, or shared contact cards. PN (`@s.whatsapp.net`), LID (`@lid`), and group (`@g.us`) JIDs are distinct addresses. A PN and a LID proven to be the same person are read and marked as [one conversation](#one-person-one-conversation).

```sh
node dist/src/cli.js resolve --phone '+12025550101'
node dist/src/cli.js contact --jid '12025550101@s.whatsapp.net'
node dist/src/cli.js contacts --query 'Example' --limit 20
```

**`0@s.whatsapp.net` is the chat where WhatsApp itself writes**, which almost every new account has. `chat`, `messages`, `incoming`, `search`, `starred`, `pinned-messages` and `download` take it, and `chats` lists it as kind `other`. It takes no answer: every command that sends, or changes a chat or a message, refuses it with `INVALID_ARGUMENT`, and so do `contact` and the profile pictures. The CLI does not mark it as read, archive it or pin it, because nobody has checked yet what WhatsApp does with that.

## Resolve a phone number (`resolve`)

Requires an open connection and `+` followed by 8–15 digits (nonzero start; no punctuation or inferred country codes). It asks what Baileys `onWhatsApp` asks, and keeps WhatsApp's own word.

| `data.status` | Meaning                                                                                                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `confirmed`   | One affirmative SDK result matched the requested PN JID (or the alternate Brazilian 8/9-digit mobile spelling when WhatsApp itself returned it). Returns a usable `data.jid`. |
| `unknown`     | Missing, partial, ambiguous, mismatched, or failed SDK response (`data.jid: null`).                                                                                           |

- Always check `data.status`, not just `ok: true`.
- `unknown` never proves that a number has no WhatsApp. `data.reason` says what came: `whatsapp-answered-out` (WhatsApp answered `out` for that number, which should mean that it has no WhatsApp, but this was not checked with a real account yet), `missing-or-partial-response`, `alternate-jid-not-accepted`, `sdk-query-failed` or `conflicting-pn-lid-associations`. Runtimes from before 2026-12-30 give `missing-or-partial-response` for an `out` too.
- Confirmed verification persists locally and authorizes first contact to that **exact** PN JID (never to an unobserved LID alias, and never bypassing `--allow-jid`).
- A later lookup without an affirmative match revokes prior verification (for Brazilian mobiles, under both 8- and 9-digit spellings). Verification never creates an observed chat.

## Inspect identity and mappings (`contact`)

Offline query returning exact identifiers, verification status, contact metadata (`name`, `notify`, `username`, `verifiedName`, `status`) with per-field `source`/`observedAt`, and PN/LID `mapping`:

| `mapping.status` | Meaning                                                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------- |
| `known`          | Unambiguous PN/LID association from SDK events, message keys, key store, or PN route queries.                    |
| `unknown`        | No association established (`phone: null` for LIDs).                                                             |
| `conflict`       | Contradictory association evidence (`phone: null` for LIDs). Blocks first contact; inspect with `contact --jid`. |

Contradictory evidence (including a PN send's USync route query returning a different LID, `source: "baileys.executeUSyncQuery/lid"`) is retained permanently; conflicting PNs route to the exact PN rather than either LID.

A send on a `proven` route tells the account's other devices the PN you named (`peer_recipient_pn`, as WhatsApp Web does), so they show the number on the LID conversation. The CLI never sends a PN it took from a LID, from the SDK's cache or from an unproven route, and a direct send to a LID names none ([sending](sending.md#files-contact-cards-routes-and-downloads)).

## Look up contacts (`contacts`)

Offline lookup finding candidate PN/LID JIDs by observed `name`, `verifiedName`, `notify` (case/accent-insensitive substring, `>= 2` chars), or phone digits (`>= 3` digits; never matches LID digits or group subjects).

- **Not authorization**: results are candidates to inspect, never permission to send.
- Returns `{jid, observedChat, matchedFields, contact}`, ordered by observed chats (most recently active first), then JID. A proven person is one result, with [`joined`](#one-person-one-conversation). Page with `--limit` (max 100) and `--offset`.

### Contact summary

Shared by `contacts`, `chats --include contact` and `group --members`:

- `phone`: `+` followed by the PN digits (of the mapped PN for a LID while `mapping === "known"`), else `null`.
- `mapping`: `"known" | "unknown" | "conflict"`.
- `labels`: observed `name`, `verifiedName`, `notify` entries (`{field, value, jid}`; `jid` is omitted when it is the row's own). Alias labels are included only when `mapping === "known"`. When both JIDs have a `name`, the first one counts: the one from the account's contacts before one that came with old messages, then the last observed. `contacts` in [`contact`](#inspect-identity-and-mappings-contact) has the same order, and the other fields follow it.

## One person, one conversation

WhatsApp can hold one person under two JIDs: the phone number (PN) and the LID. While `mapping === "known"`, the CLI shows them as one conversation. `chat`, `messages`, `incoming`, `search --jid`, `read`, `unread`, `archive`, `unarchive` and `download` accept either JID and answer the same.

- `chats` and `contacts` list the person once, under `jid`: the LID once that half has a chat and a stored message (or is the only half with a chat), otherwise the PN. A LID chat known only from your own acknowledged send does not take the name yet, because it is not a send target.
- `joined: {jid, jids: [LID, PN]}` says that both halves are included. It is on `chats`, `chat` and `contacts` rows and beside `data` on `messages` and `incoming`, and is absent when the other half has no chat and no messages. `joined.jid` is the name used in `chats`.
- A message keeps the JID it is stored under: a row's `jid` is shown when it differs from the one you named. `send --quote-id` and `react` accept that JID, or the person's number for a message stored under the LID, sent only when the route is `proven` to that LID. Otherwise they are refused, with `details.storedIn` when the other half has the message.
- Only `known` joins. `unknown` and `conflict` stay two conversations, and a pair that becomes `conflict` later separates again with nothing lost.
- Joining never authorizes sending: `send` still goes by the exact JID you name.

## Linked peer hint

`chat`, `messages`, and `incoming` on a PN or LID also add an envelope `linkedPeer` field beside `data`, describing the other half:

```json
{
  "linkedPeer": {
    "mapping": "known",
    "jid": "123450001@lid",
    "observedChat": true,
    "hasMessages": true,
    "unread": true,
    "latestIncoming": { "id": "FICTIONAL-IN-009", "timestamp": 1700000300 },
    "activityAt": 1700000300
  }
}
```

- `observedChat`, `hasMessages`, `activityAt` and `existence` are that half's own. `unread`, `archived`, their basis and `latestIncoming` are the whole conversation's, the same as in `data`.
- There is nothing more to read or mark under the peer JID: the answer already includes it. Doing so with its own key is harmless and repeats the same mark.
- When `mapping` is `"unknown"`, `linkedPeer` is omitted. When `"conflict"`, `jid` is `null` and no peer state is shown. When `"known"`, null fields and `available: true` are omitted.
- Mapping evidence never authorizes sending to the peer JID.
- `observedChat: true` means a local conversation exists for the peer. When it rests only on your own server-acknowledged send on a proven route, the peer also carries the same `existence` object as `chat` ([sending](sending.md)).

# Recipients and contact identity

Address recipients only by an **exact observed JID** or a **confirmed PN JID** returned by `resolve`. Never address or authorize by display name, LID digits, or shared contact cards. PN (`@s.whatsapp.net`), LID (`@lid`), and group (`@g.us`) JIDs are distinct and never merged.

```sh
node dist/src/cli.js resolve --phone '+12025550101'
node dist/src/cli.js contact --jid '12025550101@s.whatsapp.net'
node dist/src/cli.js contacts --query 'Example' --limit 20
```

## Resolve a phone number (`resolve`)

Requires an open connection and `+` followed by 8–15 digits (nonzero start; no punctuation or inferred country codes). Uses Baileys `onWhatsApp`.

| `data.status` | Meaning                                                                                                                                                                       |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `confirmed`   | One affirmative SDK result matched the requested PN JID (or the alternate Brazilian 8/9-digit mobile spelling when WhatsApp itself returned it). Returns a usable `data.jid`. |
| `unknown`     | Missing, partial, ambiguous, mismatched, or failed SDK response (`data.jid: null`).                                                                                           |
| `not-found`   | Explicit negative result (`data.jid: null`).                                                                                                                                  |

- Always check `data.status`, not just `ok: true`.
- Confirmed verification persists locally and authorizes first contact to that **exact** PN JID (never to an unobserved LID alias, and never bypassing `--allow-jid`).
- A later inconclusive or negative lookup revokes prior verification (for Brazilian mobiles, under both 8- and 9-digit spellings). Verification never creates an observed chat.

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
- Returns `{jid, observedChat, matchedFields, contact}`, ordered by observed chats (most recently active first), then JID. Page with `--limit` (max 100) and `--offset`.

### Contact summary

Shared by `contacts` and `chats --include contact`:

- `phone`: PN digits, or mapped PN while `mapping === "known"`, else `null`.
- `mapping`: `"known" | "unknown" | "conflict"`.
- `labels`: observed `name`, `verifiedName`, `notify` entries (`{field, value, jid, source, observedAt}`; in `compact`, `observedAt`, `source`, and redundant `jid` are omitted). Alias labels are included only when `mapping === "known"`.

## Linked peer hint

Because PN and LID histories stay separate, `chat`, `messages`, and `incoming` on a PN or LID add an envelope `linkedPeer` field beside `data`:

```json
{
  "linkedPeer": {
    "mapping": "known",
    "jid": "123450001@lid",
    "observedChat": true,
    "hasMessages": true,
    "activity": { "timestamp": 1700000300, "source": "message.messageTimestamp" },
    "unread": true,
    "archived": null,
    "latestIncoming": { "id": "FICTIONAL-IN-009", "timestamp": 1700000300, "available": true }
  }
}
```

- When `mapping === "known"` and the peer has messages or activity, read it explicitly with `--jid <linkedPeer.jid>` and guard it with its own `latestIncoming`.
- When `mapping` is `"unknown"`, `linkedPeer` is omitted. When `"conflict"`, `jid` is `null` and no peer state is shown. When `"known"`, `activity` collapses to `activityAt` and null fields / `available: true` are omitted.
- Mapping evidence never authorizes sending to the peer JID.
- `observedChat: true` means a local conversation exists for the peer. When it rests only on your own server-acknowledged send on a proven route, the peer also carries the same `existence` object as `chat` ([sending](sending.md)).

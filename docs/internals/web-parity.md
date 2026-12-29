# WhatsApp Web parity

How to decide what the CLI should report when it disagrees with WhatsApp Web. WhatsApp Web is the reference a person trusts: when it shows a state and the CLI shows another, either the CLI keeps a guarantee an agent needs or it is rigid without reason. This guide is the method; [decisions](../decisions.md) records each outcome.

## Method

1. **Write a gabarito** (answer key): a short list of scenarios, each with the actions to take, the expected WhatsApp Web state and the CLI state to compare. Keep it outside the repository (it names real test chats and times).
2. **Observe in a test browser**: run each scenario on test conversations only, and record what WhatsApp Web shows after each action, with the UTC time of every action.
3. **Compare with the CLI**: read the CLI's projection and events journal for the same moments, read-only.
4. **Classify each difference**:
   - _a guarantee an agent needs_: the CLI must stay stricter (for example it never advances observed state optimistically, never marks a chat read because an agent read it, never derives identity from a display name). Keep it and document why.
   - _rigidity without reason_: the CLI asks for evidence WhatsApp Web does not need and that does not protect an agent. Propose a rule that follows WhatsApp Web.
5. **Decide with the owner**: each proposed rule needs the owner's approval and an entry in [decisions](../decisions.md) with Why, Source and Tests.
6. **Implement with offline tests**: one fictional test per scenario, injected I/O, restart where the scenario crosses one. Add an [SDK shape fixture](baileys.md#sdk-shape-fixtures) when the rule reads an SDK shape no fixture pins.
7. **Check live, read-only**: after deploy, repeat the scenarios and compare again, without sending or marking anything from the CLI.

## Roles

Every gabarito run splits the work by platform, so the main worker's context holds the comparison, not other platforms' command output:

- **Main worker**: runs the scenarios in order, asks the two helpers for each action or reading, compares their reports with the CLI, and writes the report.
- **Browser helper** (a subagent): drives only the test browser, through the DevTools protocol. It reads WhatsApp Web's state (chat list badges, unread markers) and reports it in a few lines. It never opens or clicks a conversation other than the agreed test ones, because opening a chat in WhatsApp Web reads it.
- **Phone helper** (a subagent): drives only the phone, through ADB. It performs the agreed actions (open a chat, mark unread, send a test message) and reports the UTC time of each one.

Neither helper runs CLI commands, and the main worker does not drive the browser or the phone directly.

## First example: unread

The [unread gabarito](read-unread.md#own-device-read-receipts) found these differences. Times, chats and contents are omitted.

| Scenario                                                     | WhatsApp Web             | CLI before                      | Class     | Rule now                                                   |
| ------------------------------------------------------------ | ------------------------ | ------------------------------- | --------- | ---------------------------------------------------------- |
| Phone reads a chat that had unread messages                  | read                     | unread unless a zero came first | rigidity  | the own receipt for the newest incoming message reads it   |
| Same in a LID, group or brand-new chat                       | read                     | unread                          | rigidity  | same rule                                                  |
| A new message after the phone read                           | unread, counting from it | unread                          | agrees    | kept                                                       |
| Chat marked unread, then an old message read on the phone    | stays unread             | stays unread                    | guarantee | kept: a marker leaves only by mark-read or a newer message |
| Chat marked unread, then a newer message arrives and is read | read                     | unread                          | rigidity  | the newer message turns the marker into a count            |
| Receipt arrives before its message (reconnect)               | read                     | unread                          | rigidity  | the receipt waits for its message                          |
| Another participant reads a group message                    | unread                   | unread                          | guarantee | kept                                                       |
| An agent reads the chat through the CLI                      | unread                   | unread                          | guarantee | kept: the CLI never marks read by reading                  |

## Second example: read/unread from the CLI

The read/unread gabarito followed a chat where the CLI marked a chat read and then unread right after two replies; WhatsApp Web kept the plain count instead of the unread marker. Reading WhatsApp Web's code showed that it compares the patch's message range with its own and discards the mark when its own range encloses the received one ([read range](read-unread.md#app-state-mutations-and-local-echoes)). Times, chats and contents are omitted.

| Scenario                                                                                | WhatsApp Web                                                    | CLI before                                                                | Class    | Rule now                                                                                                            |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------- |
| Two replies, the first stored a second before the server stamp                          | read, then unread marker                                        | range cites the newest second only: both ignored                          | rigidity | range in WhatsApp Web's shape, own messages from 2 s earlier                                                        |
| One reply, or none, then read and unread                                                | read, then unread marker                                        | applied only when no reply straddled a second                             | rigidity | same rule                                                                                                           |
| An incoming message the CLI has not stored                                              | keeps its count                                                 | ignored                                                                   | agrees   | kept: the range still omits it, so WhatsApp Web discards                                                            |
| The account reads on the phone                                                          | read by its read receipt, no patch                              | read (own-device receipt)                                                 | agrees   | kept                                                                                                                |
| `read` sends no read receipt                                                            | (a person's device sends a receipt)                             | app-state only                                                            | owner    | kept for now: a receipt shows blue ticks to the contact                                                             |
| Archive after two own sends in a row, the first stored a second before the server stamp | not archived: the action is ignored                             | newest-second range: left out the first send                              | rigidity | newest-second range plus own messages from 2 s earlier ([why](read-unread.md#app-state-mutations-and-local-echoes)) |
| Archive over an incoming message the CLI has not stored                                 | not archived (its comparison, run with made-up ranges)          | same range                                                                | agrees   | kept: the range still omits it                                                                                      |
| Own messages deleted, or edited with encryption, after the last incoming message        | a row under the ID of the deletion or edit                      | range left the deletion and the edit out: read and unread ignored         | rigidity | the range lists them ([what is a message there](read-unread.md#app-state-mutations-and-local-echoes))               |
| The last incoming message is deleted by its author or an administrator                  | a row under the ID of the deletion, at the time of the original | range cited only the original, or an older boundary                       | rigidity | the boundary stays there, and the range lists the deletion                                                          |
| `unread` with two incoming messages deleted only for the account after the boundary     | cites them; the phone applies its mark                          | range left them out and had 48 more, pins above all: the phone ignored it | rigidity | the range cites what WhatsApp Web sends ([read range](read-unread.md#app-state-mutations-and-local-echoes))         |

## Third example: first message to a phone number

The gabarito followed a first message the CLI sent to a phone number on a `proven` route. WhatsApp Web, on another device of the same account, showed the new LID conversation as "unknown user" until the person replied. Reading WhatsApp Web's code showed where it learns the phone number of a LID conversation: `WAWebProcessPhoneNumberMapping` records the pair from `peer_recipient_pn` on the account's own messages from other devices, and `WAWebSendMsgCreateFanoutStanza` puts that attribute on every 1:1 send to a LID whose number it knows. In the account's store, every own message WhatsApp Web had sent to a LID conversation arrived with `remoteJidAlt` (the SDK's name for it), and none sent by the CLI did. WhatsApp Web never emits `pnForLidChatAction`; it only applies one that arrives. Times, chats and contents are omitted.

| Scenario                                         | WhatsApp Web                     | CLI before               | Class     | Rule now                                                  |
| ------------------------------------------------ | -------------------------------- | ------------------------ | --------- | --------------------------------------------------------- |
| First send to a phone number (route `proven`)    | sends `peer_recipient_pn`        | LID only: "unknown user" | rigidity  | the proven send carries the PN the operator named         |
| The person replies                               | number shown (`sender_pn`)       | number shown             | agrees    | kept                                                      |
| Send to a phone number whose route is `unproven` | (sends to the PN)                | sends to the PN          | agrees    | kept: no attribute                                        |
| Direct send to a LID                             | sends the number it has learned  | no PN                    | guarantee | kept: the CLI sends no PN the operator did not name       |
| Repair an unknown conversation without a message | never emits `pnForLidChatAction` | nothing                  | agrees    | kept: no app-state write; the next proven send repairs it |

## Fourth example: one person, two chats

Two accounts were compared with WhatsApp Web, by totals only, from backups. 41 people on one and 11 on the other had messages under both the PN and the LID, all with a `known` mapping. In every pair the PN part ended before the LID part began and, in the last 100 messages of each half, no message ID was in both: WhatsApp had moved one conversation once. The halves often disagreed on read or archive.

| Scenario                                                 | WhatsApp Web                | CLI before                   | Class     | Rule now                                                |
| -------------------------------------------------------- | --------------------------- | ---------------------------- | --------- | ------------------------------------------------------- |
| A person with a PN part and a LID part                   | one chat, under the LID     | two chats, each with half    | rigidity  | one conversation while the mapping is `known`           |
| Archive or read of that person                           | one state                   | two states, the PN one stale | rigidity  | the half whose state changed last answers               |
| Mark on that person                                      | one chat to patch           | one patch per half           | rigidity  | one patch, to the half with the newest message          |
| A person with messages only under the PN, marked archive | archived where it was found | patch to the PN              | agrees    | kept: the patch goes to the PN (8 cases, weak evidence) |
| Mapping `unknown` or `conflict`                          | not compared                | two chats                    | guarantee | kept: never joined by name or by guess                  |

## Fifth example: number of unread messages

On 21 chats where WhatsApp Web showed a number, the raw count the CLI had stored from the history snapshot was the same in 19 of the 20 without a read point (values 1 to 7) and missing in one. The only chat with a read point had the same count of stored messages after it. In 7 of the 21 the CLI had stored fewer incoming messages than the number, so counting rows alone would be wrong. Totals only; chats and contents are omitted.

| Scenario                                    | WhatsApp Web | CLI before | Class    | Rule now                                                                           |
| ------------------------------------------- | ------------ | ---------- | -------- | ---------------------------------------------------------------------------------- |
| History snapshot with a count               | that number  | no number  | rigidity | the phone's total, exact until something may be missing                            |
| Messages after a known read point           | their number | no number  | rigidity | stored messages after it                                                           |
| An unread message is deleted for everyone   | not observed | no number  | open     | provisional: it stops counting; none left, no number                               |
| An unread message that cannot be decrypted  | not observed | no number  | open     | provisional: not counted, `atLeast`                                                |
| A missed call                               | not observed | no number  | open     | provisional: not counted, `atLeast`                                                |
| A chat with 3 unread, marked unread by hand | not observed | no number  | open     | provisional: no number while the mark stands                                       |
| The phone reads only part of the messages   | not observed | no number  | open     | provisional: what is left after the newest receipted one, `atLeast` inside a total |
| The largest number shown                    | not observed | no number  | open     | provisional: counting stops at 1,000, `atLeast`                                    |

## Sixth example: order and list of chats

| Scenario                                        | WhatsApp Web     | CLI before            | Class    | Rule now                                                          |
| ----------------------------------------------- | ---------------- | --------------------- | -------- | ----------------------------------------------------------------- |
| The account answers a chat                      | moves to the top | stays where it was    | rigidity | a CLI send moves it once accepted                                 |
| The account reacts to a message                 | stays            | stays                 | agrees   | kept                                                              |
| A chat without any message from a person        | not listed       | listed                | open     | `chats --with-messages` leaves it out; the default is unchanged   |
| A chat whose messages were cleared, not deleted | not observed     | listed, text withheld | open     | provisional: `--with-messages` keeps it while messages are stored |

## Seventh example: unread here, read on WhatsApp Web

The archived chats of two accounts were compared with WhatsApp Web, by totals and states only, from backups. Of about 10,000 chats, 3 were unread here and read there. In two of them no own receipt for the newest incoming message was on record, only for an older one. The third kept a mark made by hand on another device: no `read=true` was on record, only an own receipt for the newest message.

One of the first two had been answered from another device, so answering was a possible reason. It is not a general one: of the 10 chats that are unread here and whose last message was sent from another device, WhatsApp Web showed 8 with a count, 1 marked unread and 1 read.

| Scenario                                                | WhatsApp Web            | CLI before | Class     | Rule now                                                                   |
| ------------------------------------------------------- | ----------------------- | ---------- | --------- | -------------------------------------------------------------------------- |
| Answered from another device, no receipt for the newest | unread in 9 of 10       | unread     | guarantee | kept: own messages never read a chat                                       |
| The receipt for the newest message is not on record     | read (2 archived chats) | unread     | guarantee | kept: without evidence the chat stays unread, the safe side for an agent   |
| Marked by hand, then read, and no `read=true` on record | read (1 archived chat)  | unread     | guarantee | kept: a receipt does not clear a mark; a newer message or `read=true` does |

Why the evidence was missing is not known. Any later zero, `read=true` or own receipt for the newest message settles the first two; the mark leaves as in [manual unread markers](read-unread.md#manual-unread-markers).

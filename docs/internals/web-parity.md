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

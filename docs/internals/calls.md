# Calls: how they work, end state and plan

Status: approved (owner, 2027-01-02). Built so far: [the calls are seen](#how-the-calls-are-seen), also [in the app](#in-the-app), and [the engine can be loaded](#how-it-is-loaded). No call can be made or answered yet. The rest of this page says what calls must do when they are done, how they are built, and the order of the work. Each pull request replaces its part of the plan with how it works, and adds its decisions to [decisions.md](../decisions.md).

## How the calls are seen

`runtime-calls.ts` listens to each `<call>` stanza of the socket (`CB:call`), beside the SDK and before it confirms the stanza, which WhatsApp then never sends again. `store-calls.ts` keeps what it said. The event `call` of the SDK is not used, because [it hides why a call ended](calls-reference.md#baileys), and neither is `setCallStanzaHandler`, which is one place only and is for the engine.

### What a client gets

Over the socket, as in the CLI: `{"command": "calls", "limit": 20, "offset": 0}`, with a `jid` for one person or group. The answer is an array, the last call first, whose rows always have all of these ([what each one means](../user/history.md#calls-calls)):

```json
{
  "id": "FICTIONAL-CALL-1",
  "jid": "123450001@lid",
  "direction": "incoming",
  "group": false,
  "video": false,
  "caller": "123450001@lid",
  "callerPn": "12025550101@s.whatsapp.net",
  "state": "ended",
  "outcome": "not-answered",
  "startedAt": 1767225600000,
  "endedAt": 1767225612000
}
```

The journal has one entry of kind `calls` for each change of a row, which `events` with [`waitMs`](overview.md#hearing-of-a-change) hears at once. Its `data` is `{"id", "state", "outcome"}`, with no person: ask `calls` for the row. An entry with the same state and outcome as the one before says that another field changed.

- **`offered` is the only state that can be ringing.** An offer that waited at the server while the runtime was off is told as `offered` only if it is still fresh.
- **New values of `state` and `outcome` come** with the calls that the runtime makes. A client shows one that it does not know as `unknown`.
- **The ID is that of the message** that the SDK makes up for some missed calls and group calls. A client that shows both must leave one out.

### In the app

The conversation of the desktop app shows each call of its person or group, as `calls --jid` gives it, [among the messages](../../apps/desktop/docs/conversation.md#calls). It asks again at each change of the journal, so a call comes and ends on screen without a command of its own. It leaves out the message made up for a call that it shows, and a call without a `jid`, which is of no conversation.

### What a stanza says

| Stanza                                                                                   | What is taken from it                                                                        |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `offer`, `offer_notice`                                                                  | That the call began, when, and whether it is of a group or video. It can say that it is over |
| `terminate` with `accepted_elsewhere`                                                    | `answered-elsewhere`                                                                         |
| `terminate` with `rejected_elsewhere`                                                    | `declined-elsewhere`                                                                         |
| `terminate` with `timeout`                                                               | `not-answered`, if the offer was seen                                                        |
| `terminate` with no reason, or `group_call_ended`                                        | The same for a received call; `completed` after an answer to an own one; else `unknown`      |
| `terminate` with any other reason, or of a received call with a `duration` and no reason | `unknown`                                                                                    |
| `accept`, `reject` of the other side                                                     | `answered`, `declined`, for an own call. One member who declines does not end a group call   |
| `accept`, `reject` of an own device                                                      | As the two `_elsewhere`, for a received call                                                 |
| Any other                                                                                | Nothing                                                                                      |

- **Neither order nor repetition matters.** What was seen is a set, and the outcome comes from the whole set. Each time is the earliest one seen.
- **No end, no claim.** 120 s after the offer, which is more than WhatsApp lets a call ring, a call without an end becomes `unknown`. An own call that was answered becomes `unknown` when the runtime starts again. An end that comes later still counts.
- **Who it is**: the caller is `call-creator`, without its device, and only when the stanza came from that person, from a device of the account, or from no person at all. WhatsApp says who sent a stanza, and the sender writes the creator: when they are two people, or a number and a LID not proven to be one, `caller`, `jid` and `direction` are `null`. `caller_pn` is kept as `callerPn` and is never an [identity mapping](../decisions.md#identity-and-lid). The direction is `null` when the account does not know its own JID of that kind. A stanza for a known ID that names another caller, or comes from somebody outside the call, is ignored. In a group call any member can end the ringing, but what one says of the account's devices counts as `unknown`.
- **Not kept**: keys, servers, tokens, media settings, or the stanza.

### Limits

- Not proven with a real call on the runtime. In WhatsApp Web, real calls showed an offer, its end with no reason, and a decline. [The reference](calls-reference.md) says what of the rest was only read in code.
- Whether WhatsApp tells this device of calls made on another device of the account was not observed.
- `call-log.sync`, with the calls that the phone keeps, needs Baileys 7.4.0. Without it, calls from when this device was not linked, and what WhatsApp does not deliver later, are not known.
- If somebody who is not proven to be the caller is heard first, as by a member's end that comes before the offer, what the caller sends later may be ignored. The call then says `unknown` or leaves `caller` as `null`, and claims nothing false.
- The group that an offer names is what its sender said, as is the end of a group call.
- A voice chat that a group opens without ringing may look like a group call.

## End state

A person makes and answers one-to-one voice calls in the desktop app, with no browser. An agent sees that a call happened.

- **The person**, in the app: a call that rings, answer, decline, mute, hang up, call from a conversation, and the calls in that conversation.
- **The agent**, in the CLI: who called or was called, when, and how it ended. It neither makes, answers nor declines a call, and the CLI has no command for it (owner, 2027-01-02, for answering; making and declining follow the same rule until the owner says otherwise).
- **Nobody is called or answered by itself**, by the app or by the runtime.

Out of this series: video, group calls, call links, screen sharing, recording, transcription and telephone numbers outside WhatsApp. A group call is listed as such and does not ring.

What was learned from WhatsApp Web and from the code of the engine, for who builds each part, is in [calls: what is known](calls-reference.md).

### Done means

| Measure, both ends on a good network          | WhatsApp Web | Goal here                      |
| --------------------------------------------- | ------------ | ------------------------------ |
| From the command to ringing on the other side | 0.84–0.88 s  | 1.5 s at most                  |
| From the answer to sound, for who called      | 0.26–0.29 s  | 0.5 s at most                  |
| Delay of the sound, one way                   | 0.28–0.32 s  | 0.4 s at most                  |
| Memory of a runtime that never had a call     | –            | no more than now               |
| Memory added by the engine in a call          | –            | 50 MB at most                  |
| First server of the media does not answer     | opens three  | uses another, in 3 s at most   |
| The same key used twice, a crash or a restart | –            | one call at most, never redial |

## The engine

[`baileys-voip`](https://github.com/WhiskeySockets/Baileys/tree/master/packages/voip) (MIT), from the maintainers of Baileys. It uses the socket that the runtime has and opens no other connection. Signaling, encryption and codecs are whatsapp-rust compiled to WebAssembly; `node-datachannel` (native, MPL-2.0) carries the media.

Tried offline on 2027-01-02, version 0.1.4 with the pinned fork:

- The engine loads in 14 ms. Its own 14 smoke tests and 21 host tests passed, and a 10 s tone crossed from one engine to another.
- Both ends together added 46 MB of memory and used a tenth of a processor core.
- **It is behind WhatsApp Web in two things.** Who answers connects only after the answer, and each side used one of the three servers offered.
- **Real calls with WhatsApp Web work**, in both directions: the [first gate](#gates) passed.

It is a month old. So its version is exact, its update is never automatic, and only one module of the CLI imports it ([decision](../decisions.md#sdk-and-fork-maintenance)).

### How it is loaded

`createCallEngine(sock)`, in [call-engine.ts](../../src/call-engine.ts), loads both packages and gives back the manager of calls of that socket. Nothing else in `src/` may import them, and it does so only when it is called: `pnpm health` refuses anything else. The runtime does not call it yet, which is for pull request 3.

- **The handler of `<call>` stanzas changes hands in it**: the engine takes the place of whoever had it. Wait for `destroy()` of one before making another on the same socket: one that ends later takes out the handler of the new one.
- **It refuses before a call begins.** The engine looks for its native file only as it dials, so this module loads that first. When it or the WebAssembly does not load, the error is `PRECONDITION_FAILED` with `details.reason: "calls-unavailable"`, which goes to a client as any other refusal. No handler of the engine stays in the socket, so the SDK confirms the calls by itself.
- **Its log is off**, and its errors come only by the `error` event of the manager: listen to it, and never pass its text on.
- **Where it goes**: in a clone, in the [bundle](../operations/release.md#the-engine-of-calls) and in [the app](../../apps/desktop/docs/disk-image.md#what-it-asks-of-macos), whose native file is signed with it.

## Architecture

```text
agent → CLI ──────┐
                  ├→ private socket → runtime → calls → baileys-voip → the same Baileys socket
desktop app ──────┘   (control, audio)    ↓                  ↓
  microphone, speaker                  SQLite       media servers of WhatsApp
```

- **The runtime owns the call, and the app its sound.** The microphone, the speaker and the cancelling of echo are in the app. The runtime passes the audio on and stores none.
- **Without the app, a runtime is as today.** It [writes down the call](#how-the-calls-are-seen) and does nothing else. The engine loads only when a client that can take calls is connected and an offer comes, or when one calls. So a computer with agents alone pays nothing, and another device of the account rings as before.
- **Calls are in the protocol of the socket, without a command of the CLI**, as the [pairing QR and the unlinking](../decisions.md#output-contract) are. This is a contract and not a lock: any program of this user can use the socket.
- **One call at a time for each account.** Another that comes in is shown and can be declined.
- **One engine for each connection.** A new Baileys socket gets a new one. A call does not survive the loss of the connection: it ends, with that reason.
- **The route is that of a send.** A number goes to the LID that the server proved ([sending](../decisions.md#sending-and-idempotency)). The historical cache of the SDK, which the engine would use, proves nothing. Without a proven route the call is refused.
- **Nothing of a call blocks messages.** An error of the engine ends the call and leaves the connection as it is.

### Requests

Names are final only in the pull request that adds them. `calls` and its entry in `events` are [built](#what-a-client-gets), and these are missing:

| Who          | Request                                                  | What it does                                                          |
| ------------ | -------------------------------------------------------- | --------------------------------------------------------------------- |
| Only the app | `call-start`, with a `key`                               | Calls                                                                 |
| Only the app | `call-answer`, `call-reject`, `call-hangup`, `call-mute` | For the ID of a call                                                  |
| Only the app | `call-audio`                                             | The sound, both ways: PCM of 16 bits, one channel, 16 kHz, 60 ms each |

### What is certain

- **`call-start` is a send.** The key and the ID of the call are stored before the offer leaves. The same key gives the same record; an uncertain call is never made again by itself.
- **States**: `starting`, `offered`, `ringing`, `connecting`, `active`, `ended`, each with its time. Of a call of another device of the account only [less is known](#what-a-client-gets). `ringing` is a device of the other side that said so. `active` is that media flows, not that a person listens.
- **How it ended** is separate. To what is [told today](#what-a-stanza-says) it adds: hung up by whom, connection lost, and media failed.

### Privacy and safety

- **No call is recorded**, by the runtime or by the app.
- **No audio, number, key or address of a server in logs, in the journal or in observability.** Only states, times and counts.
- **A forgotten call ends.** When the app with the sound leaves and does not come back in 15 s, and when the runtime stops.

## Work

| #   | Pull request                             | Needs | Done when                                                                                                     |
| --- | ---------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------- |
| 1   | CLI: see the calls                       | –     | Done: [how the calls are seen](#how-the-calls-are-seen)                                                       |
| 2   | Runtime: the engine, and its packages    | A     | Done: [how it is loaded](#how-it-is-loaded)                                                                   |
| 3   | Runtime: call, answer, decline, hang up  | 1, 2  | Two engines of the tests talk offline. Key, crash, lost connection and a client that leaves are proven        |
| 4   | Runtime: the sound over the socket       | 3     | A test client hears and speaks; one that is slow harms no other request                                       |
| 5   | Connect while it rings, another server   | 3     | A test where the first server is silent still connects in 3 s; the answer waits for no connection             |
| 6   | App: the calls in the conversation       | 1     | Done: [in the app](#in-the-app)                                                                               |
| 7   | App: a call rings, answer, mute, hang up | 4     | The owner approves the look in a sample first. Echo is cancelled, and the microphone is open only in the call |
| 8   | App: call from a conversation            | 7     | One click calls the person of the conversation, once                                                          |

What can go together (owner, 2027-01-02: in parallel where it can):

1. 1 and 2.
2. 3 and 6.
3. 4 and 5.
4. 7, then 8.

Two that go together do not change the same file of the runtime at length: the calls live in modules of their own, and `runtime.ts` only connects them.

## Gates

- **A. Passed on 2027-01-02: real calls with `baileys-voip`.** Five, between a Business account of the owner with the engine and the WhatsApp Web of another: three answered, with sound both ways, one declined by the engine and one not answered. The sound takes about 215 ms one way, and none was lost. Two things are [still to solve](calls-reference.md#real-calls-with-the-engine): who called hears late when the engine answers (pull requests 3 to 5), and the engine says late that the other side rings (pull request 3).
- **B. Real calls after 5 and after 7**, with a phone on a mobile network, against the table above.
- **C. Before a version of the app with calls is given to others**: the authors of the engine say that MLow, the codec of WhatsApp, was written again without its code, and leave its use as a question of license and origin. The owner decides.

## Questions open

- Whether WhatsApp limits or blocks an account that calls from here. No report was found, which proves nothing. The first weeks are with the accounts of the owner, by hand.

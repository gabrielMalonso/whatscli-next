# Calls: how they work, end state and plan

Status: approved (owner, 2027-01-02). Built so far: [the calls are seen](#how-the-calls-are-seen), also [in the app](#in-the-app), and a client of the socket [makes, answers, declines and ends them](#how-a-call-is-made-and-answered), with [its sound](#the-sound), still without a screen. The rest of this page says what calls must do when they are done, how they are built, and the order of the work. Each pull request replaces its part of the plan with how it works, and adds its decisions to [decisions.md](../decisions.md).

## How the calls are seen

`runtime-calls.ts` listens to each `<call>` stanza of the socket (`CB:call`), beside the SDK and before it confirms the stanza, which WhatsApp then never sends again. `store-calls.ts` keeps what it said. The event `call` of the SDK is not used, because [it hides why a call ended](calls-reference.md#baileys). `setCallStanzaHandler`, which is one place only, decides [who confirms the stanza](#whose-stanzas-go-to-the-engine), and does so after it was written down.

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
  "endedBy": null,
  "startedAt": 1767225600000,
  "ringingAt": null,
  "answeredAt": null,
  "activeAt": null,
  "endedAt": 1767225612000
}
```

The journal has one entry of kind `calls` for each change of a row, which `events` with [`waitMs`](overview.md#hearing-of-a-change) hears at once. Its `data` is `{"id", "state", "outcome"}`, with no person: ask `calls` for the row. An entry with the same state and outcome as the one before says that another field changed.

- **A received call can be answered here only while it is `ringing`.** `offered` may ring on another device. An offer that waited at the server while the runtime was off is told as `offered` only if it is still fresh.
- **New values of `state` and `outcome` can come.** A client shows one that it does not know as `unknown`.
- **The ID is that of the message** that the SDK makes up for some missed calls and group calls. A client that shows both must leave one out.

### In the app

The conversation of the desktop app shows each call of its person or group, as `calls --jid` gives it, [among the messages](../../apps/desktop/docs/conversation.md#calls). It asks again at each change of the journal, so a call comes and ends on screen without a command of its own. It leaves out the message made up for a call that it shows, and a call without a `jid`, which is of no conversation.

### What a stanza says

| Stanza                                                                                   | What is taken from it                                                                                                                                            |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `offer`, `offer_notice`                                                                  | That the call began, when, and whether it is of a group or video. It can say that it is over                                                                     |
| `terminate` with `accepted_elsewhere`                                                    | `answered-elsewhere`                                                                                                                                             |
| `terminate` with `rejected_elsewhere`                                                    | `declined-elsewhere`                                                                                                                                             |
| `terminate` with `timeout`                                                               | `not-answered`, if the offer was seen                                                                                                                            |
| `terminate` with no reason, or `group_call_ended`                                        | The same for a received call; `completed` after an answer to an own one; else `unknown`                                                                          |
| `terminate` with any other reason, or of a received call with a `duration` and no reason | `unknown`                                                                                                                                                        |
| `preaccept` of the other side                                                            | `ringing`, for a call that this runtime made                                                                                                                     |
| `accept`, `reject` of the other side                                                     | `answered`, `declined`, for an own call. One member who declines does not end a group call, and a `reject` with a reason is of one device: the others still ring |
| `accept`, `reject` of an own device                                                      | As the two `_elsewhere`, for a received call                                                                                                                     |
| Any other                                                                                | Nothing                                                                                                                                                          |

- **Neither order nor repetition matters.** What was seen is a set, and the outcome comes from the whole set. Each time is the earliest one seen.
- **No end, no claim.** 120 s after the offer, which is more than WhatsApp lets a call ring, a call without an end becomes `unknown`. When the runtime starts again, an own call that was answered becomes `unknown`, and so does any that this runtime had: made, ringing or answered here. An end that comes later still counts.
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
- **It is behind WhatsApp Web in two things**, which [the runtime makes up for](#the-servers-of-the-media). Who answers connects only after the answer, and each side used one of the three servers offered.
- **Real calls with WhatsApp Web work**, in both directions: the [first gate](#gates) passed.

It is a month old. So its version is exact, its update is never automatic, and only one module of the CLI imports it ([decision](../decisions.md#sdk-and-fork-maintenance)).

### How it is loaded

`createCallEngine(sock, …)`, in [call-engine.ts](../../src/call-engine.ts), loads both packages and gives back the manager of calls of that socket, a function that takes a stanza, and one that closes it. Nothing else in `src/` may import them, and it does so only when it is called: `pnpm health` refuses anything else.

**The engine gets a view of the socket, and not the socket.** In it:

- **The handler of stanzas stays ours.** What the engine installs is kept apart, and gets only what we give it. So a manager that ends late takes nothing from the next one.
- **An offer passes by us as it leaves.** The engine chooses the ID of a call and gives it back only after the offer, so the ID is committed there. If that fails, or nobody asked for this call, the offer does not leave.
- **Once it is closed, nothing leaves.**
- **It teaches the SDK no identity.** With each offer the engine would store its `caller_pn` as the number of that LID, and move the Signal session. The SDK does not do that by itself with a call, and uses that map to choose to whom it encrypts. The cost: a caller whose only session is still under the number cannot be answered here.
- **Its log is off, and its errors go nowhere.** They can have a number, a JID or an address.
- **The getters of the socket are as they were.** The engine uses none of them: its state comes from functions and objects that stay live.

**It refuses before a call begins.** The engine looks for its native file only as it dials, so this module loads that first. When it or the WebAssembly does not load, the error is `PRECONDITION_FAILED` with `details.reason: "calls-unavailable"`. The next call tries again.

**A dial takes 3 s at most**, and not the 10 s of the engine. Nothing stops one that is under way: a call that is given up does not wait for it, and if it opens later it is closed. It would also keep the process alive, so the process of a runtime that stopped well ends 0.5 s later, whatever is still open.

**Where it goes**: in a clone, in the [bundle](../operations/release.md#the-engine-of-calls) and in [the app](../../apps/desktop/docs/disk-image.md#what-it-asks-of-macos), whose native file is signed with it.

## How a call is made and answered

[runtime-call-control.ts](../../src/runtime-call-control.ts) has the one call of the account, and [call-start.ts](../../src/call-start.ts) what a call shares with a send. Only over the socket:

| Request                           | What it does                                                                    | Answer                |
| --------------------------------- | ------------------------------------------------------------------------------- | --------------------- |
| `call-start`, `key` and `jid`     | Calls one person. The answer comes when the offer left                          | `{"request", "call"}` |
| `call-answer`, `callId`           | Answers a call that is `ringing` here. Asked for again, it is the same call     | `{"call"}`            |
| `call-reject`, `callId`           | Declines one, on every device of the account, also during another call          | `{"call"}`            |
| `call-hangup`, `callId`           | Ends the call that this runtime is in, also before the answer                   | `{"call"}`            |
| `call-mute`, `callId` and `value` | [Mutes](#muting) this side, or gives it its voice back                          | `{"call", "muted"}`   |
| `call-audio`, `callId`            | Makes of its connection [the sound of the call](#the-sound)                     | `{"call", "muted"}`   |
| `events`, with `takesCalls: true` | The usual [wait](overview.md#hearing-of-a-change), of a client that takes calls | The usual one         |

`call` is the row of [`calls`](#what-a-client-gets), and `callId` its `id`. `request` is the record of the key, as of any send, with the `callId`.

### A client that takes calls

It says so in the wait for events that it already does: `{"command": "events", "after": 812, "waitMs": 25000, "takesCalls": true}`. It is there while such a wait is open, and for 15 s after the last one ended, after a request of the table above, or after the last [sound](#the-sound) that it sent. There is nothing to undo: a client that dies closes its socket, and that ends its wait.

- **Without one, all is as if the runtime had no calls.** The engine does not load, the SDK confirms the stanzas, and the other devices ring as before.
- **When the last one leaves, the call ends**, 15 s later. Any client that takes calls counts, whoever began the call.
- **A connection that is lost without being closed**, as through SSH, is noticed when its `waitMs` ends, and the 15 s come after it. Use a short one in a call.

### Whose stanzas go to the engine

Each connection has one handler, of the runtime, and one engine, which loads with the first call. The handler takes a received call when a client is here and its offer, as it was written down, is live, of one person, by voice, and of somebody with whom this runtime may speak (`--allow-jid`). That same stanza then wakes the engine. From there on the stanzas of this call go to the engine, which says who confirms each one. Those of any other call are of the SDK: of a group, by video, of another device, of an offer that waited at the server, or of one that came before the client.

- **Written down first, always.** The SDK asks the handler before it tells who listens, in the same turn, so the handler waits for the turn to end.
- **It always answers, in 5 s.** WhatsApp holds its next stanzas until then, and the SDK its events. An engine that takes longer is closed with its calls, and the SDK confirms the stanza.

### What happens in a call

| `state`      | A call made here                                     | A received call                     |
| ------------ | ---------------------------------------------------- | ----------------------------------- |
| `starting`   | Written down, and nothing says yet that it left      | –                                   |
| `offered`    | The offer was written to the connection              | Offered to the account              |
| `ringing`    | A device of the other side said that it rings        | It can be answered or declined here |
| `connecting` | The other side answered, and media does not flow yet | Answered here, and the same         |
| `active`     | Media flows. It is no proof that a person listens    | The same                            |
| `ended`      | With an `outcome`                                    | With an `outcome`                   |

- **The journal has the time of each**, and the row those of `ringing`, of the answer and of `active`.
- **How it ended.** To [what stanzas say](#what-a-stanza-says) it adds `connection-lost`, and `failed`, when the media or the engine failed. `endedBy` tells who hung up: `this-device` or `other-side`. The first end counts.
- **It is written down before it is done**: a call that was answered, declined or hung up here says so even if WhatsApp did not hear it.
- **Nobody answers**: 90 s after the offer the runtime hangs up, as WhatsApp Web does, and it is `not-answered`.
- **One at a time.** With a call in progress, `call-start` and `call-answer` are refused. Another that comes in rings here too, and can be declined.

### The key

- **A call is a send.** It has the checks of one: the exact JID, a conversation or a confirmed number, and `--allow-jid`. A number needs the LID that the server proves at that moment; without it nobody is called, where a message would go to the number.
- **The key is committed before the engine is asked, and the ID before the offer leaves**, in one transaction with the row of the call. `notSent: "call-failed"` is the proof that nobody was called. A record without `callId` is that too, but only once nothing can still be making the call: after a restart.
- **The same key gives the same record**, asked for together, later or after a restart, and never calls. Asked for while the call is being made, it answers when it is known whether the offer left. With `attempt: "uncertain"` and a `callId`, the offer may have left.
- **A call that is given up before its ID never leaves.** Its engine is closed, so a late offer does not pass for that of the next call.

### The sound

`call-audio` is the one request whose connection goes on after its answer. [call-sound.ts](../../src/call-sound.ts) passes the sound between it and the engine, and keeps none.

1. The client sends one line, `{"id": "1", "command": "call-audio", "callId": "FICTIONAL-CALL-1"}`. It can send sound right behind it.
2. The runtime answers one line, as to any request: `data` is `{"call", "muted"}`, or it is a refusal, and then the connection ends. The first sound can come in the same read as the line.
3. From there on, both ways, there are only blocks of 1,920 bytes: 960 samples of 16 bits with sign, little-endian, one channel, 16 kHz, 60 ms. They have no header, and a read can bring half a block or three.

- **Open it while the call is `offered`, `ringing` or `starting`**, so that nobody answers without sound. What the client sends before the call is `active` is thrown away, and until then nothing comes.
- **While it is `active`, blocks come without a pause**, with silence when the other side says nothing. A gap is a fault of the way, and not silence.
- **What the client sends goes to the engine as it comes**, and not by a clock of the runtime, which would add up to 60 ms. 180 ms after the last block that came on time, silence goes in its place until sound is back, because the engine stops sending when its source stops. A client that is muted or has no microphone sends silence, or nothing.
- **A delay does not stay.** The engine sends each block at once, and the other side plays them in a row, so one that goes ahead of time is a delay until the end of the call. At most three (180 ms) can be ahead. Of what comes in one read beyond that, the newest goes and the rest is thrown away, always whole blocks. So send each block as it is captured: three together, each time, lose some. When the sound stayed a block or more ahead for a second, one is left out, until less than one is.
- **A client that reads slowly** has at most three blocks waiting in the runtime, and the oldest are thrown away. The system holds more, which the runtime can neither see nor take back: on Linux about 50 blocks, 3 s. So a client reads all that there is at once, and keeps only the newest. One that sends too much is read more slowly.
- **One connection for each call.** A new one takes the place of the old one, which ends. So an app that comes back needs to undo nothing, and `muted` tells it how the call is.
- **The sound is a sign of its client**, each time that some comes from it. A connection that is open and sends nothing is not: one that was lost without being closed would hold the call for ever.
- **The runtime ends it when the call is over**, however it ended, also when one that rang is answered elsewhere. Why is in `calls` and in the journal. What is still on its way is lost.
- **It has none of the limits of other requests**: not the 150 s of a silent client, nor a size. It changes none of them either.

### Muting

`{"command": "call-mute", "callId", "value": true}` mutes, and `false` unmutes. From the next block on, silence goes whatever the client sends, and the other side is told. Asked for before the call is `active`, it holds from its first block, and the other side is told then. It is of the call and not of the connection. It is not in `calls` or in the journal.

`mute-failed` means that the change was made here, and that the engine did not confirm it: muted, nobody hears this side, who may look as if it were not. Unmuted, it may still not be heard. Ask again.

### The servers of the media

WhatsApp gives up to three servers to each call, with its offer or with the confirmation of ours. [call-servers.ts](../../src/call-servers.ts) connects to all of them at once, and the engine then uses one that is already open.

- **Only when it rings here.** So a client that takes calls is here, and the offer was written down. Without one nothing is dialed, and when the last one leaves, what is open for a call that rings closes. Only one call at a time has servers open: a second one that rings connects as it is answered.
- **Connecting is not answering.** Until the answer, nothing of the engine goes through these connections: it is the handshake of ICE, DTLS and SCTP, and no place is asked for. The other devices go on ringing.
- **The choice** is the first server of the list of WhatsApp, with one on port 3480 before the others, as the engine prefers, unless another opened 250 ms before it. One that falls, or does not open, is dialed again after 1 s, three times at most, and meanwhile another is chosen. If none is open at the answer, all are dialed again at once.
- **The engine is told the choice, and not fooled.** Its first packet has the token and the address of the server that it chose, so a connection to another server would carry the wrong ones. It therefore gets the stanza of WhatsApp with the chosen server alone: the confirmation of our offer waits for the choice, and a received offer is given to it again as it is answered, which it takes as WhatsApp repeating the offer.
- **The answer waits for a server only if none is open yet**, and 3 s at most. Then the engine goes on as it would alone.
- **A server that forgot us.** If nothing comes within 0.7 s of the first packet, or the connection falls before anything came, the same server is dialed once more, and the connection that speaks first stays.
- **All closes** when the call is declined, given up, answered elsewhere or over, when the connection or the engine ends, and 2 minutes after it began to ring. With the answer, all but the one in use.
- **An address is not trusted.** Only IPv4, over UDP, three servers at most, and never an address of a local, private or reserved network.

**Who calls is told that it rings**: a `preaccept` leaves as the call rings here, in the form that the engine gives it, and the same one that the engine sends with the answer is left out. With the choice of a server goes its `relaylatency`, as WhatsApp Web does, so that the other side knows which server we can use.

**A hang-up waits for no server.** Before the answer left, the other side gets a `reject`; after it, with the server still being dialed, a `terminate` at once.

### When something fails

- **The connection closes**: the call ends as `connection-lost`. One that rang here becomes `unknown`, because it may still ring on the phone. The new socket has a new engine, which loads with its first call.
- **The runtime stops**: it hangs up, and waits 1 s at most for that to leave. Without a call it waits for nothing.
- **The engine fails**: the call ends, and the connection and the messages go on. What is not contained is a fault inside its WebAssembly or its native file, which are in the process of the runtime.

Refusals are `PRECONDITION_FAILED` with `details.reason`:

| `reason`                       | When                                                                              |
| ------------------------------ | --------------------------------------------------------------------------------- |
| `calls-unavailable`            | The engine did not load. The key was not used                                     |
| `call-in-progress`             | There is another call. The key was not used                                       |
| `route-unproven`, `own-number` | Nobody was called, and the key was not used                                       |
| `call-not-found`               | No call is known by this ID                                                       |
| `call-not-supported`           | It is of a group or by video                                                      |
| `call-not-ringing`             | It is over, or began before a client was here                                     |
| `call-not-in-progress`         | The runtime is not in this call; decline one that rings                           |
| `mute-failed`                  | See [muting](#muting)                                                             |
| `call-failed`                  | It could not be answered and ended, or WhatsApp may not know that it was declined |

And those of any send, such as `connection-not-open` and `recipient-not-observed`.

### Limits of what is built

- **Proven only offline**, with two engines and small UDP servers in place of WhatsApp. No real call was made through the runtime.
- **What only a real call proves about the servers**: that an idle connection lasts while it rings, that two `preaccept` and `relaylatency` are taken as those of WhatsApp Web, that the other side is heard through a server that is not the first, and [how soon who calls hears](calls-reference.md#why-who-calls-heard-late).
- **A server that opens and then refuses or ignores us ends the call**, after 10 s, if it also ignores the second connection. To go to another server by then, the engine would have to change.
- **Giving up a call before it has an ID** closes the engine, and another that rings here at that moment becomes `unknown`.
- **A call that began before the client came cannot be answered here**: its offer is not kept.
- **The join of the pieces of the engine, of 20 ms, into blocks of 60 ms costs 40 ms** to what the client hears. Shorter blocks that way would save them, if the goal of 0.4 s is not met.

## Architecture

```text
agent → CLI ──────┐
                  ├→ private socket → runtime → calls → baileys-voip → the same Baileys socket
desktop app ──────┘   (control, audio)    ↓                  ↓
  microphone, speaker                  SQLite       media servers of WhatsApp
```

- **The runtime owns the call, and the app its sound.** The microphone, the speaker and the cancelling of echo are in the app. The runtime passes the audio on and stores none.
- **Without the app, a runtime is as today.** It [writes down the call](#how-the-calls-are-seen) and does nothing else. The engine loads only when a client [that takes calls](#a-client-that-takes-calls) is connected and an offer comes, or when one calls. So a computer with agents alone pays nothing, and another device of the account rings as before.
- **Calls are in the protocol of the socket, without a command of the CLI**, as the [pairing QR and the unlinking](../decisions.md#output-contract) are. This is a contract and not a lock: any program of this user can use the socket.
- **One call at a time for each account.** Another that comes in is shown and can be declined.
- **One engine for each connection.** A new Baileys socket gets a new one. A call does not survive the loss of the connection: it ends, with that reason.
- **The route is that of a send.** A number goes to the LID that the server proved ([sending](../decisions.md#sending-and-idempotency)). The historical cache of the SDK, which the engine would use, proves nothing. Without a proven route the call is refused.
- **Nothing of a call blocks messages.** An error of the engine ends the call and leaves the connection as it is.

### Requests

All [are built](#how-a-call-is-made-and-answered), and only the app uses them.

### Privacy and safety

- **No call is recorded**, by the runtime or by the app.
- **No audio, number, key or address of a server in logs, in the journal or in observability.** Only states, times and counts.
- **A forgotten call ends.** When the [client that takes calls](#a-client-that-takes-calls) leaves and does not come back in 15 s, and when the runtime stops.

## Work

| #   | Pull request                             | Needs | Done when                                                                                                     |
| --- | ---------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------- |
| 1   | CLI: see the calls                       | –     | Done: [how the calls are seen](#how-the-calls-are-seen)                                                       |
| 2   | Runtime: the engine, and its packages    | A     | Done: [how it is loaded](#how-it-is-loaded)                                                                   |
| 3   | Runtime: call, answer, decline, hang up  | 1, 2  | Done: [how a call is made and answered](#how-a-call-is-made-and-answered)                                     |
| 4   | Runtime: the sound over the socket, mute | 3     | Done: [the sound](#the-sound) and [muting](#muting)                                                           |
| 5   | Connect while it rings, another server   | 3     | Done: [the servers of the media](#the-servers-of-the-media)                                                   |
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

- **A. Passed on 2027-01-02: real calls with `baileys-voip`.** Five, between a Business account of the owner with the engine and the WhatsApp Web of another: three answered, with sound both ways, one declined by the engine and one not answered. The sound takes about 215 ms one way, and none was lost. One thing was [to solve](calls-reference.md#why-who-calls-heard-late): who called hears late when the engine answers. Pull request 5 removes its likely causes, and only gate B can prove it. The other, that the engine says late that the other side rings, is solved: the runtime hears it in the stanza.
- **B. Real calls after 5 and after 7**, with a phone on a mobile network, against the table above.
- **C. Before a version of the app with calls is given to others**: the authors of the engine say that MLow, the codec of WhatsApp, was written again without its code, and leave its use as a question of license and origin. The owner decides.

## Questions open

- Whether WhatsApp limits or blocks an account that calls from here. No report was found, which proves nothing. The first weeks are with the accounts of the owner, by hand.

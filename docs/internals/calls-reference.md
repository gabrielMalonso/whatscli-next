# Calls: what is known

For who builds a part of the [plan](calls.md). It says what was seen, where, and what is only read in code. Seen in WhatsApp Web 2.3000.1061382295, Baileys 7.3.1 (the pinned fork) and `baileys-voip` 0.1.4, on 2027-01-02. All of it can change: look again before you depend on a detail.

## How it was measured

Four real calls between two accounts of the owner, both in Chrome on one Mac: one each way, one declined, one not answered. Generated tones took the place of the microphone, and the time came from the clock of that Mac. Mobile networks and phones were not measured. The calls with `baileys-voip` are [below](#real-calls-with-the-engine).

| Measure                                                 | Each call               |
| ------------------------------------------------------- | ----------------------- |
| From the click to ringing on the other side             | 880, 838 ms             |
| From the answer to sound, for who called                | 293, 264 ms             |
| From the answer to sound, for who answered              | 176, 169 ms             |
| Delay of the sound, one way                             | 282 to 315 ms           |
| WhatsApp confirms an offer, and the rest of the stanzas | 222, 279 ms; 151–197 ms |
| A media server opens, by WebTransport or by SCTP        | 50 to 130 ms            |

## A call in WhatsApp Web

Who calls, in milliseconds after the click, in the first call:

| When | What                                                                                                  |
| ---- | ----------------------------------------------------------------------------------------------------- |
| 20   | Opens the microphone and warms up WebRTC, with no server yet                                          |
| 432  | Sends `offer` to the LID of the person, with the key of the call encrypted for each device            |
| 657  | The confirmation of the offer brings the list of servers: three, each with its address, token and key |
| 677  | Connects to the three by WebTransport, and to the first also by SCTP                                  |
| 801  | The servers are open. At the first packet by WebTransport it closes SCTP                              |
| 834  | Sends one `relaylatency` for each server                                                              |
| 1177 | `preaccept` came: the other side rings                                                                |
| 3483 | `accept` came: the call is active. The sound of the other side follows in 0.2 s                       |

Who answers does the same as soon as the offer comes: it connects to the three servers, sends `preaccept` and `relaylatency`, and tries the path to the other side **while it rings**. In the recording that choice was made 0.1 s after the offer, by the shortest way. The answer then sends `accept` and `mute_v2`, and starts the sound.

- **Ends.** Declining sends `reject`, and who called answers with `terminate`. Giving up sends `terminate` with no reason. `terminate` can have the reason `timeout`, `accepted_elsewhere`, `rejected_elsewhere` or `group_call_ended` (read in code). Who ends an answered call also sends `duration`.
- **An offer can say that its call is over** (read in code), with `is_call_ended="1"`, and the reason in `terminate_hint` or in itself. It is for who was offline.
- **Limits of ringing**: 60 s for who is called, 90 s for who calls.
- **Every device of the account rings**, and gets the offer with its own key.
- **The record.** WhatsApp Web stores one message of type `call_log` in the chat, and changes its outcome: `Ongoing`, `Rejected`, `Missed`, `AcceptedElsewhere`.

## Media

- **Transport by SCTP**, which `baileys-voip` uses: UDP, ICE, DTLS and one data channel agreed before, with `id: 0`, not ordered and with no retransmission. The user of ICE is the `auth_token` of the server and the password its key. Some servers answer on port 3480 only, others on the one they announce, usually 3478: try both.
- **Transport by WebTransport**, which `baileys-voip` does not have: only for servers that come with a domain. WhatsApp Web waits 500 ms for a first packet before it gives it up. The largest packet was of 1211 bytes. It was not faster than SCTP here, so it is not in the plan.
- **Codec**: MLow, 16 kHz, one channel, frames of 60 ms, variable rate, silence not sent, with correction of errors. The log shows 11 to 25 kbit/s. RTP types 120 and 122 are MLow, and 121 is MLow with redundancy.
- **Losses**: the receiver holds up to 500 ms of sound, and asks again for a lost packet.
- **Microphone**: 16 kHz, one channel, with the echo, noise and volume treatment of the browser turned on. The engine then turns its own off. Our engine has none, so **the app must treat the echo**.
- **Sound between threads** goes in shared memory in frames of 20 ms. That serves the many threads of its engine, and is no reason to do the same.

## Baileys

- `sock.ev.on('call')` gives `offer`, `ringing`, `preaccept`, `transport`, `relaylatency`, `accept`, `reject`, `timeout` and `terminate`, with `callerPn` and `offline`. Each stanza is an event, and the same call has several.
- **The event hides why a call ended.** Only the reason `timeout` has a status of its own. `accepted_elsewhere` and `rejected_elsewhere` both come as `terminate`, the same as somebody who gave up. The reason is in the stanza, which `ws.on('CB:call')` gives and takes nothing from the SDK: [the runtime reads it there](calls.md#how-the-calls-are-seen).
- **`from` is the creator of the call**, not always who sent the stanza. `chatId` is who sent it, and can be a device.
- For a `timeout`, and for the offer of a group call, Baileys also makes a message up, with the ID of the call. The unread rules already know it ([unread count](../user/chat-state.md)).
- `sock.rejectCall(callId, callFrom)` declines without the engine.
- `call-log.sync`, with the calls that the phone keeps, came in 7.4.0. The pinned fork does not have it. It could tell of calls made on the phone or while the runtime was off.
- **`sock.setCallStanzaHandler` is one place only**: a second handler takes the first one out. It sees each `<call>` before the SDK and says who confirms it. WhatsApp holds the next stanzas until that confirmation, so the handler must always end.

## `baileys-voip`

The [design](https://github.com/WhiskeySockets/Baileys/blob/master/packages/voip/DESIGN.md) is the first thing to read.

- **Creating the manager loads the engine**, 14 ms and about 13 MB, and takes the place of the handler. To load it only when an offer comes, the runtime keeps the handler and passes on the first stanza, by [a view of the socket](calls.md#how-it-is-loaded).
- **One manager for each socket.** Call `destroy()` before the next one.
- **Who answers connects after the answer.** In a test with no network, with an answer after 2.5 s, who called dialed at 65 ms and who answered only at 2,588 ms.
- **One server only.** Of three offered, each side dialed one. If it does not answer, the call fails after up to 20 s ([report](https://github.com/WhiskeySockets/Baileys/issues/3212)).
- **`dialRelay` can be ours**: it gets an address and its credentials, and gives back a channel. A dialer that opens early while it rings, and hands over what is already open, fits there.
- **The choice of the server is in the engine, and follows the stanza.** It takes the first one on port 3480 that has a token, or else the first one. Its Allocate, the first packet, carries the token and the address of that server, signed with the key of the call. So a channel to another server does not serve it, and [the stanza is what changes](calls.md#the-servers-of-the-media).
- **The same offer, given to it again, takes the place of the first**, while the call is not answered: that is its own way with an offer that WhatsApp repeats. It sends its `receipt` again.
- **As who answers it sends no `relaylatency`.** As who calls it sends one, of the server that it chose.
- **It sends its Allocate and a ping every second**, and gives up after 10 s without an answer. Its source says that a server drops who is silent for about 4 s: not seen here.
- **`resolvePeer` asks the cache of the SDK** when it gets a number. Give it the proven LID.
- **`Active` comes with the media**, and `Ended` has `by`: `local`, `peer` with a reason, `media` or `connection`. An `error` with no listener only goes to the log.
- **`missed` and `endedElsewhere`** are events of the manager, with a reason.
- **Sound** is PCM of 16 bits, one channel, 16 kHz, in frames of 960 samples. `call.receiver.subscribe()` gives it, and an `AudioPlayer` with `StreamType.Raw` sends it. A player that gets no sound sends nothing, so a live source must not stop. `AudioPlayer` has a clock of its own, which adds up to a frame of delay: a call takes anything with its `subscribe` and `unsubscribe`, and writes at once.
- **What comes out is in pieces of 20 ms**, 640 bytes, from the moment the media connects, every 20 ms, as zeros when the other side is silent, muted or sends nothing (measured offline on 2027-01-02).
- **What goes in leaves at once, and too much stays as delay.** Eight frames written together left in 5 ms. With one frame each 60 ms, a sound was heard after about 100 ms at the other engine; three frames more, once, made that 260 ms, and ten or sixteen 345 ms, until the end of the call. Beyond 16 frames it throws away the new ones.
- **`setMuted` sends `mute_v2`**, and from there on the engine sends silence by itself.
- **Native file**: `node-datachannel` 0.33.7 has one package for each system, 12.9 MB on Linux and 8.7 MB on macOS, and no install script. It has OpenSSL 3.5.9 inside. The engine is 4.7 MB of WebAssembly.
- **Group calls have open defects** in 0.1.4, and are out of this series.
- **Never pass its log on**: at its lowest levels it has numbers and stanzas.

- **A dial that is under way cannot be given up.** `destroy()` does not stop it, and its timer, of 10 s, keeps the process alive. What can be given up is the wait: if `dialRelay` rejects, the engine ends the call and sends `terminate` at once. `createNodeDatachannelDialer({ timeoutMs })` makes it shorter. The `cleanup()` of `node-datachannel` does not stop it either.
- **`place()` gives the call back after its offer left**, and not before its confirmation. The ID is first seen in the `sendNode` of that offer.
- **An offer that comes gets a `receipt` and no `preaccept`**, which goes out only with the answer. WhatsApp Web sends it at once.
- **`learnIdentity` stores the `caller_pn` of each offer** in the map of the SDK, and moves the Signal session to that LID.
- **It never gives up by itself** on a call that nobody answers.

### Memory

Measured on 2027-01-02 on Linux, offline, with the other end in another process and the media over plain UDP. A runtime that had no call: 127 MB, the same as before calls could be made. In a call that receives sound: 32 to 37 MB more, in four runs. It stays with the process after the call, because WebAssembly and the native file do not leave it.

With the sound going both ways over the socket for 40 s, and **both engines in the same process**: 30 and 42 MB more than before the call, in two runs, and 13% of a processor core.

### Delay of the socket

Measured on 2027-01-02, with a real socket and an engine that gives back what it gets: a block goes to the runtime and back in 0.4 ms (p50), 0.7 ms (p95) and 4.6 ms at most, of 663, and none was lost. Beside another call whose client reads nothing and sends as fast as it can: 0.3, 0.6 and 1.6 ms. In a call, the blocks came each 60.0 ms (p50), 61.2 (p95) and 67 ms (p99.9).

### Real calls with the engine

Five calls on 2027-01-02, between version 0.1.4 with the pinned fork, on a Business account of the owner, and WhatsApp Web, on a personal one. Three were answered, with sound both ways, one was declined by the engine, and one was not answered.

| Measure                                                         | Each call               |
| --------------------------------------------------------------- | ----------------------- |
| The sound to the engine and back, which sent it back as it came | 424, 430, 438, 429 ms   |
| So its delay, one way                                           | about 215 ms            |
| From `accept()` of the engine to connected media                | 284 ms                  |
| From the answer to firm sound, for who called the engine        | 1.1 to 1.6 s            |
| The same, when the engine called                                | 0.43 s                  |
| Packets lost, and frames made up to hide a loss                 | none, by its own counts |

- **When the engine answers, who called hears late.** The first packet arrives 0.1 s after the call is active, but the sound is firm only after 1.1 to 1.6 s. The goal is 0.5 s. [What is known of why](#why-who-calls-heard-late).
- **`ringing` comes late.** When the engine calls, its state stays in `offering` while the other side rings, and goes through `ringing` only as they answer. The real sign is the `preaccept`, in the stanza, where the runtime reads it, or in the `call` event of the SDK.
- **`enable_web_calling` does not matter here.** That Business account has it off in WhatsApp Web, and it made and received calls with the engine.

### Why who calls heard late

Looked for on 2027-01-02, in the source of the engine and in the recordings. **The cause is not proven**: of those calls there is no recording on the side of who called.

- **It is not the sound that the engine makes.** Between two engines, offline, who calls hears a firm tone 0.13 to 0.19 s after the answer, with a server that is ready, and it does not falter.
- **Dialing explains only a part**: 0.1 to 0.2 s of it.
- **What was missing is what WhatsApp Web does while it rings.** In the recording where it calls another WhatsApp Web, it gets `preaccept` and `relaylatency` 2 s before the answer. With the first it changes its state, and from then on the first sound that comes starts the call, even before `accept`. With the second it knows by which server to reach the other side, and it says that it has none until then. The engine sent `preaccept` together with `accept`, and no `relaylatency`. When the engine calls, the other side did all this while it rang, and the sound was firm in 0.43 s.

So the runtime now sends both as it rings, and answers with the server open. If a real call is still late, the next thing to look at is a recording of who calls: when each of these stanzas came, and what its receiver did with the first second of packets.

| From the answer to firm sound, for who called, between two engines offline | Each call     |
| -------------------------------------------------------------------------- | ------------- |
| Before, with a server that takes 130 ms to open                            | 272 to 303 ms |
| Now, with the same servers, after 1.2 s ringing                            | 131 to 186 ms |

The three connections that wait take about 5 MB, measured with the native file and servers that do not answer. The side that answers, alone in its process and over plain UDP, grew by 33 to 61 MB in a call of 15 s: 41 MB in the middle of 18 runs, and 50 MB in the middle of 15 runs before this change. With the three connections that is about 46 MB, where the limit is 50. One run in three would go over it, so the limit holds for a usual call and not for each one.

## Testing with no WhatsApp

The repository of the engine has what is needed in `packages/voip/test`: `loopback.ts` joins two real engines through a small UDP server of the test, and `wasm-smoke.test.ts` checks the stanzas against an invented host. Both ran with the pinned fork: 14 and 21 tests passed, and a 440 Hz tone came out at the other end as 440 Hz. Measure a tone and its frequency, not only that bytes came. `test/call-loopback.ts` has our own, made from it: two invented sockets, each with a whole manager of calls from `createCallEngine`. The servers of the loopback speak plain UDP, so the real path, DTLS and SCTP, is proven only by a real call.

## Measuring again in WhatsApp Web

Only the coordinator does it, with the owner, and between accounts of the owner. An account that serves patients or clients is used only with their word, for some minutes, and its page is reloaded at the end.

- The page gives its modules by `require(name)`. Useful: `WAWebVoipGatingUtils` (what is on), `WAWebCallCollection` (`activeCall` and its state), `WAWebVoipStackInterface` (accept, reject, end), `WAWebVoipStartCall`.
- **All the trace comes from one place**: wrapping `LOG`, `WARN` and `ERROR` of `WALogger`, and keeping the lines of calls. They are functions of templates: pass all the arguments on. Mask long numbers and long tokens before keeping anything.
- **Put a generated tone in the place of `getUserMedia`**, and a meter with the volume at zero before the speaker. Then no room is heard, and turning the tone on and off gives the delay.
- **Act only on a call from the other account of the test**, and stop if any other comes.
- Calls on the Web depend on `enable_web_calling`, which WhatsApp turns on for each account. Do not force it. Calls with the engine [do not](#real-calls-with-the-engine).

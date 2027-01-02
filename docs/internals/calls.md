# Calls: end state and plan

Status: proposed. Nothing here is built yet. This page says what calls must do when they are done, what was measured in WhatsApp Web, and the order of the work. Each pull request replaces its part of the plan with how it works, and adds its decisions to [decisions.md](../decisions.md).

## End state

A person or an agent makes and answers one-to-one voice calls from an account of whatscli-next, with no browser.

- **An agent** sees who is calling and who called, calls a number, answers, declines and hangs up. It plays an audio file into the call, records the other side when told to, or exchanges live audio over the socket of the runtime.
- **A person** has the same in the desktop app, with the microphone and the speaker: a call that rings, answer, decline, mute, hang up, and the calls in the conversation.
- **Nobody is called or answered by itself.** Rules such as opening hours, who may be called or an automatic answer belong to the repositories that use the CLI.

Out of this series: video, group calls, call links, screen sharing, transcription and telephone numbers outside WhatsApp. A group call is listed as such and is not answered.

### Done means

| Measure, both ends on a good network          | WhatsApp Web | Goal here                      |
| --------------------------------------------- | ------------ | ------------------------------ |
| From the command to ringing on the other side | 0.84–0.88 s  | 1.5 s at most                  |
| From the answer to sound, for who called      | 0.26–0.29 s  | 0.5 s at most                  |
| Delay of the sound, one way                   | 0.28–0.32 s  | 0.4 s at most                  |
| Memory of a runtime that never had a call     | –            | no more than now               |
| Memory added by the engine in a call          | –            | 50 MB at most                  |
| First server of the media does not answer     | uses another | uses another, in 3 s at most   |
| The same key used twice, a crash or a restart | –            | one call at most, never redial |

## What was observed in WhatsApp Web

On 2027-01-02, version 2.3000.1061382295, four real calls between two accounts of the owner, both in Chrome on one Mac: one in each direction, one declined and one not answered. Generated tones took the place of the microphone. One computer and one network: mobile networks and phones were not measured.

- **The path is open before the answer.** Both sides connect to the media servers while it rings. The answer only starts the sound.
- **Several servers at once.** The offer came with three, and both sides opened all of them and then chose the one with the shortest way.
- **Two transports race.** WebTransport and WebRTC (SCTP) open together, and SCTP closes once the other answers. Each took 50 to 130 ms, and neither was always first. So WebTransport is no gain worth building now.
- **Sound**: MLow at 16 kHz in frames of 60 ms, which the log shows moving between 11 and 25 kbit/s. Echo, noise and volume are handled by the browser, not by the engine.
- **Signaling**: `offer`, `preaccept`, `relaylatency`, `accept`, `transport`, `mute_v2`, `reject`, `terminate`, `duration`. WhatsApp took 150 to 200 ms to confirm most of them, and 220 to 280 ms for an offer.
- **The record**: a declined call is `Rejected` on both sides; one that the caller gave up is `Missed`.
- **Not every account can call from WhatsApp Web.** One Business account had `enable_web_calling` off. Whether that also stops a call from here is not known.

## The engine

[`baileys-voip`](https://github.com/WhiskeySockets/Baileys/tree/master/packages/voip) (MIT), from the maintainers of Baileys. It uses the socket that the runtime has and opens no other connection. Signaling, encryption and codecs are whatsapp-rust compiled to WebAssembly; `node-datachannel` (native, MPL-2.0) carries the media.

Tried offline on 2027-01-02, version 0.1.4 with the pinned fork:

- The engine loads in 14 ms. Its own 14 smoke tests and 21 host tests passed, and a 10 s tone crossed from one engine to another.
- Both ends together added 46 MB of memory and used a tenth of a processor core.
- **It is behind WhatsApp Web in two things.** Who answers connects only after the answer, and each side used one of the three servers offered.
- **Not proven yet**: a real call with it. That is the [first gate](#gates).

It is a month old. So its version is exact, its update is never automatic, and only one module of the CLI imports it.

## Architecture

```text
agent → CLI ──┐
              ├→ private socket → runtime → calls → baileys-voip → the same Baileys socket
desktop app ──┘                      ↓                  ↓
                                  SQLite       media servers of WhatsApp
```

- **The runtime owns the call.** It goes on after a command ends. One call at a time for each account; another that comes in rings and can be declined.
- **The engine loads with the first call, not with the runtime.** The runtime keeps the handler of `<call>` stanzas and loads the engine when an offer comes or a call is made, before it confirms that stanza. An account that never has a call pays nothing.
- **One engine for each connection.** A new Baileys socket gets a new one. A call does not survive the loss of the connection: it ends, with that reason.
- **The route is that of a send.** A number goes to the LID that the server proved ([sending](../decisions.md#sending-and-idempotency)). The historical cache of the SDK, which the engine would use, proves nothing. Without a proven route the call is refused.
- **Nothing of a call blocks messages.** An error of the engine ends the call and leaves the connection as it is.

### Commands

Names are final only in the pull request that adds them.

| Command                                  | What it does                                                   |
| ---------------------------------------- | -------------------------------------------------------------- |
| `calls`                                  | The calls of the account: who, when, direction, how each ended |
| `call start --jid JID --key KEY`         | Calls. `--play FILE` and `--record FILE` are optional          |
| `call answer --call ID`                  | Answers the one that rings, with the same two options          |
| `call reject --call ID`                  | Declines, on every device of the account                       |
| `call hangup --call ID`                  | Ends it                                                        |
| `call show --call ID`                    | State, duration and how it ended                               |
| `events --kind calls`, with its `waitMs` | Says that one rings, and each change, as for messages          |

Live audio is a mode of the socket protocol, without a command, as the [stream of a file](overview.md#media-over-the-socket): PCM, signed 16 bits, one channel, 16 kHz, 60 ms in each block, both ways.

### What is certain

- **`call start` is a send.** The key and the ID of the call are stored before the offer leaves. The same key gives the same record; an uncertain call is never made again by itself.
- **States**: `starting`, `offered`, `ringing`, `connecting`, `active`, `ended`, each with its time. `ringing` is a device of the other side that said so. `active` is that media flows, not that a person listens.
- **How it ended** is separate: declined, not answered, hung up by whom, answered on another device, connection lost, media failed, or unknown.
- **A call that the runtime did not see whole is `unknown`**, never `missed`.

### Privacy and safety

- **Recording happens only with `--record`, for that call.** The file is private to the user of the computer. The CLI does not tell the other person; who uses it must.
- **No audio, number, key or address of a server in logs, in the journal or in observability.** Only states, times and counts.
- **A forgotten call ends.** When the client with the live audio leaves and does not come back in 15 s, when the played file ends and nothing else holds the call, at 60 minutes unless told otherwise, and when the runtime stops.

## Work

| #   | Pull request                                       | Needs | Done when                                                                                                                                   |
| --- | -------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | CLI: see calls and decline                         | –     | `calls`, `call reject` and the journal work with Baileys alone. Calls of before an upgrade stay as they were                                |
| 2   | Runtime: the engine, and its packages              | A     | It loads only with a call, in a clone, in the bundle and in the app. Where its native file is missing, calls are refused and all else works |
| 3   | CLI: call, answer and hang up, with files          | 2     | Two runtimes of the tests talk offline, and key, crash, lost connection and limits are proven                                               |
| 4   | Live audio over the socket                         | 3     | A test client hears and speaks; one that leaves, or is slow, harms no other command                                                         |
| 5   | Connect while it rings, and use another server     | 3     | A test where the first server is silent still connects in 3 s; the answer waits for no connection                                           |
| 6   | App: a call rings, answer, decline, mute, end      | 4     | The owner approves the look in a sample first. Echo is cancelled, and the microphone is open only in the call                               |
| 7   | App: call from a conversation, and the calls in it | 1, 6  | The conversation shows each call and how it ended, and a click calls                                                                        |

Notes for who does each one:

- **1**: Baileys emits `call` and has `rejectCall`. What a companion sees of a call answered or made on the phone must be observed, not supposed. The unread rule for a missed call ([web parity](web-parity.md)) does not change here.
- **2**: `pnpm bundle` has no native file today, so this changes a [decision](../decisions.md#runtime-daemon-and-operations). In the app for macOS the file is signed with the certificate of the app, and Node.js gets no new entitlement.
- **5**: opening early can live in a relay dialer of our own, which the engine accepts. Racing the servers may need a change in `baileys-voip`: offer it there first, and do not fork it.
- **Automated tests never call WhatsApp.** Two engines and a server of the test are enough.

## Gates

- **A. One real call with `baileys-voip`, before pull request 2.** The coordinator does it with the owner, between two accounts of the owner, in both directions, and writes the numbers here. If the engine cannot talk to WhatsApp Web and to a phone, the plan stops and is thought again.
- **B. Real calls after 3 and after 5**, with an iPhone or Android on a mobile network, against the table above.
- **C. Before a version of the app with calls is given to others**: the authors of the engine say that MLow, the codec of WhatsApp, was written again without its code, and leave its use as a question of license and origin. The owner decides.

## Questions open

- Whether WhatsApp limits or blocks an account that calls from here. No report was found, which proves nothing. The first weeks are with the accounts of the owner, by hand.
- Whether an account without calls in WhatsApp Web can call from here.

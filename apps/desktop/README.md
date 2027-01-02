# Desktop app

A light desktop window for several WhatsApp accounts, on top of the CLI in this repository.

The CLI's runtime keeps the WhatsApp connection and the messages. This app shows them and sends what you write: it talks to each account's private control socket, on this computer or on another one over SSH. Agents keep using the CLI at the same time.

Status: early work. It shows the state of each account, its chats as WhatsApp Web lists them, a search, and [the conversation](docs/conversation.md) with its [photos, stickers, audio, videos and documents](docs/media.md). A panel beside the chat says who it is with, with what the menu of the chat does at hand, searches inside it, and lists its media, documents and links. The ticks of a message of yours say what became of it. You can write, also in private to [someone of a group](docs/conversation.md#who-wrote), answer, [send files](docs/conversation.md#photos-videos-audio-and-documents), [record voice messages](docs/conversation.md#voice-messages), send [stickers](docs/conversation.md#stickers) and [forward messages](docs/conversation.md#forwarding), and from the [menu](docs/conversation.md#menus) of a message react to it, edit, delete, star or pin it. The menu of a chat archives, pins or [mutes](docs/notifications.md#muting-a-chat) it, or marks it read or unread. On macOS, from an `.app`, new messages show [notifications](docs/notifications.md). The robot after the accounts opens [what agents did](docs/agents.md) in all of them, and the gear below, [the settings](docs/settings.md). Opening a chat [marks it read](docs/conversation.md#what-opening-a-chat-reads), as in WhatsApp, and sends nothing. The interface is in Brazilian Portuguese. See [the plan](docs/plan.md).

## Requirements

For an account on this machine, the `.app` needs nothing else: it brings the runtime and its Node.js, and [opens at the QR](docs/accounts.md#the-first-one) while it has no account. The plain executable brings neither, and uses the [CLI installed](../../README.md#quick-start) here.

For an account on another machine you need, there, the CLI installed, the account [paired](../../docs/user/getting-started.md#pair-your-account) and its runtime running, and here `ssh HOST` working without a password prompt.

A runtime that is on is used as it is, and the app never upgrades one ([which one it uses](docs/accounts.md#where-the-cli-is)). When an account cannot connect, it says why, with a command you can run or a button.

On a Mac it needs macOS 15 or newer: its colors come from `light-dark()`, and others from those, which the web view of the system does since Safari 18. On Linux, WebKitGTK does since 2.46.

To build it: macOS or Linux, Node.js 24.18+ (24.x), pnpm 10.24.0, and Rust through [rustup](https://rustup.rs), which installs the version in `rust-toolchain.toml`. Linux also needs WebKitGTK and the headers of OpenSSL (`libwebkit2gtk-4.1-dev` and `libssl-dev` on Debian and Ubuntu), and, to play the videos of WhatsApp, a GStreamer decoder of H.264 (`gstreamer1.0-libav`); see [Tauri's prerequisites](https://v2.tauri.app/start/prerequisites/).

## Install and use

Without an account, the app opens at [the QR of the first one](docs/accounts.md#the-first-one). Those that are there already, also on other machines, go in a [private settings file](docs/accounts.md#the-file).

To build and open it:

```sh
cd apps/desktop
pnpm install --frozen-lockfile
pnpm app:build
./target/release/whatscli-desktop
```

This installs nothing for the CLI, and installing the CLI installs nothing for the app.

On a Mac with Apple silicon, this makes the `.app`, with the runtime and Node.js inside:

```sh
pnpm --dir ../.. install --frozen-lockfile --ignore-scripts   # what the runtime is made of
pnpm app:build && pnpm app:bundle
open target/release/bundle/macos
```

`scripts/app-bundle.ts` puts there the [bundle of the CLI](../../docs/operations/release.md#the-bundle) and the official Node.js, only its executable, both with their licenses. It brings one fixed version from nodejs.org, and stops unless it has the SHA-256 written there. The file stays in `.tmp/app-bundle`, so the next time needs no network. This `.app` is not signed: it is for the Mac that made it. [`pnpm app:dmg`](docs/disk-image.md) makes the signed disk image, for any Mac with Apple silicon, and [`pnpm app:release`](docs/releasing.md) publishes a version. On Linux x64 the same command makes `target/release/bundle/linux`, only for the tests.

## The accounts

They stand in a row over the list, under its name, each its [profile picture](docs/media.md#profile-pictures), or its initials in [its color](docs/settings.md#a-color-for-each-account); the one on screen says its name too. On the corner stands how many of its chats are unread, and, only when something is wrong, a mark: a clock while it connects, a triangle when its runtime has no WhatsApp, a barred circle when it holds another account, and a cross when it does not answer. A `?` in place of the number means that it is not known. An account that is off is faded, and stays out of everything else. Pointing at one shows its whole name and says the same in words. Where they do not fit, the row scrolls. One account alone has no row.

With more than one account, the first is **Todas**: the chats of every account in one list, by time, with the same filters and search. Each row says its account, and so do the header of the open chat, its panel, and the text box, with the number that answers under the mouse. The same person in two accounts is two chats. A draft, an answer, a reaction or a mark stays in the account of its chat, and there is no way to answer by another one. When an account is down, the list names it and goes on with the others; a count with a `+` can then have more.

## The chat list

Its top is one line: "Conversas", or the name of the only account, with the number of the account on screen, or how many accounts there are, under the mouse and for a screen reader; beside it the filter, whose menu has Tudo, Não lidas, Do agente and Arquivadas and, after a line, Favoritas; and the magnifying glass, which opens [the search window](#the-search-window). Any filter but Tudo has the color of the app, so that nobody forgets that only some chats are there. The menu is a list of `src/list/List.tsx`, where another filter, such as the groups, is one more line.

It has the chats of WhatsApp Web's main list. Chats without messages, or with only system notices, and status posts are hidden: the app asks the runtime for `withMessages`, and hides what an older one still sends. A person is one row when [the runtime joins](../../docs/user/identity.md#one-person-one-conversation) their phone-number and LID chats; the app never joins them itself, so an older runtime shows two.

The chats stand in blocks, each with a heading: Fixadas, De volta, Esperando você, Hoje, Ontem, Últimos 7 dias, Mais antigas and, at the end, Sem data. The day is that of the activity that orders the chats, and an empty block does not show. De volta and Esperando você are only in Tudo. The other filters have the same blocks, and so does Todas, with the chats of every account in each one. Do agente and Arquivadas have no Fixadas. The starred messages are one block without a heading.

- Pinned chats stand at the top of Tudo and Não lidas, with a pin on their row, the last one pinned first: a new message does not move them. The app asks the runtime for them apart, so also one from long ago is there at once. WhatsApp keeps three for each account. In Todas, those of every account stand together, by when they were pinned. A pinned chat without messages also takes one of the three places, and is hidden as any other without them. An older runtime does not say which are pinned.
- **Esperando você** has the people who wrote last and whose chat is unread, however old it is, the newest message first: the ones with the green mark on their row. Once it is read, opened here, on another device or by an agent, the chat goes to its day at once, also while it is open; marked unread by hand, it is there again. One that the runtime does not know to be unread has no mark, and is not there. Any message of theirs counts, also a thank you, a voice message, a sticker or one deleted since: the app does not guess from what it says. Any message of the account answers it, sent by you or by an agent, from here or from the phone. A reaction, the notice of a pin and a system notice neither ask nor answer. Groups and archived chats never ask for one, and a pinned chat stays in Fixadas. A clock says how long ago that last message came, in yellow from 4 hours on. The number beside the heading is how many there are, with the ones below, `3+` while there can be more.
- **What you left there without sending waits in the same block**, before the people: the chats that say "Rascunho:" or "Não enviada:", also for a voice message, the one you left last at the top. A chat goes there as you go on to another, or back to the list in a narrow window, also a group, one from long ago, one that was put off, or an archived one, which then has the mark of the archive on its row. It is still archived, and in Arquivadas too: nothing is asked of WhatsApp. Sent, it leaves for its place by time, and an archived chat leaves the archive as in WhatsApp. With the text erased, it goes back to where it was as you leave it. A pinned chat stays in Fixadas. None of this counts as unread. What was still [in the boxes](docs/conversation.md#what-was-written-outlives-the-app) as the app ended is there when it opens, in the same order.
- **Adiar**, in the menu of a chat, takes it out of the list for one hour, until 20:00, until tomorrow at 9:00 or until Monday at 9:00. It waits in **Adiadas**, a folded block that stays at the foot of the list, with when it comes back. At that time it stands in **De volta**, near the top and with a clock, until it is opened. It is back before if someone writes there, and "Trazer de volta" brings it at once. Both can be undone for a moment. [More](docs/snoozing.md).
- **Do agente** has the chats where the last message of the account was sent by an agent, newest first, also when the person wrote again after it, and also groups. What was sent before the runtime wrote down who sends is not known as an agent's. "Pode faltar conversa." says that the app could not find out for some, such as a group with more than 400 messages since.
- When someone pins a message, the row says so, "Você fixou uma mensagem.", with the time of the pin, until there is a newer message. The chat keeps its place and gets nothing unread.
- In Não lidas, the open chat stays in its place once it is read, and leaves as another is opened, as in WhatsApp Web (owner, 2026-12-29; this text was not reviewed yet).
- A crossed bell marks a chat [muted in this app](docs/notifications.md#muting-a-chat), which still counts as unread.
- A number in the color of the app is how many messages of a chat are unread, `3+` when it is at least that many. When the runtime does not know how many, as after a chat is marked unread by hand or in an older runtime, there is only a mark, as large as one with a number (asked for by the owner on 2026-12-29; this text was not reviewed yet). A number without a name is grouped for reading; without either, the row says "Contato sem nome" in gray, and pointing at it shows the identifier.
- With the mouse at rest on a chat, a card out of the list shows what waits there, [without opening it](docs/peeking.md).
- A list without rows says so in its middle, with an icon and two or three words, once it is known that there are none.
- One tick is sent, two are delivered, two in blue are read.
- What a chat says takes up to two lines, and a chat whose words fit in one is lower (asked for by the owner on 2026-12-29; this text was not reviewed yet). The marks stand at the end of the last line, only when there is something to tell: in a direct chat the photos, videos, audios and documents that came since the last own message, `+` when there can be more, then the robot when an agent wrote the last message, the pin, the bell and the number of unread messages. With the lower rows every chat has one line. So it is in Todas, where the marks stand on the line of the account, which gives them room.
- The height of a row comes from the start of the text that [the list of chats](../../docs/user/output.md) carries, measured without drawing it, so a chat keeps its height when it comes on screen, unless its newest event is a reaction or a pin, or its last message was deleted only here. A name in the text counts as one of the usual length, because it is read later. A runtime from before those texts refuses them: the app asks again without them, and the rows on screen get their height together, once all of them were read.
- "Favoritas", at the end of the menu of the filter, has the messages with a [star](docs/conversation.md#menus), newest first, each with its chat and the picture of it. "Mais opções", which had only this, is gone (the owner asked for more care in these screens on 2026-12-29, and has not reviewed this text yet). They take the place of the list until the arrow or Esc, and choosing one opens its chat at that message. In Todas, those of every account stand together. A star of a message that the runtime does not have is not there, and an older runtime has no such list.

| Key                     | Action                                                |
| ----------------------- | ----------------------------------------------------- |
| Up, Down                | Choose a chat, or a result in the search window       |
| Page Up/Down, Home, End | Go further, in the list                               |
| Enter                   | Open what is chosen                                   |
| Space                   | [Look](docs/peeking.md) at the chosen chat, or stop   |
| Ctrl+K, Cmd+K           | Open or close the [search window](#the-search-window) |
| Cmd+1 to Cmd+9          | Open one of the first nine chats of the list          |
| Ctrl+Tab                | Back to the chat before, also of another account      |
| `/`                     | Open that window, when no text box has the keyboard   |
| Esc                     | Leave the starred messages, back to the list          |
| `1` to `4`              | Choose a filter, in the list                          |
| Tab                     | From the chosen chat to the buttons of its row        |
| Alt+Left, Alt+Right     | Move the [account](docs/accounts.md#their-order)      |
| Ctrl+, or Cmd+,         | Open [the settings](docs/settings.md)                 |
| Ctrl or Cmd with +, −   | [Zoom](docs/settings.md#zoom) in or out; with 0, back |
| Shift+F10, menu key     | Menu of the chosen chat, in the list                  |
| Enter, Shift+Enter      | In the text box: send, break the line                 |
| Esc                     | In the text box: cancel the answer                    |
| Esc                     | While a voice message is there: throw it away         |
| `:` and two letters     | In the text box: [emoji](docs/conversation.md#emoji)  |

The settings of the app list these keys too. With [an option](docs/settings.md#writing-and-sending), Enter breaks the line and Cmd+Enter sends, or Ctrl+Enter outside a Mac.

Outside a Mac, Ctrl+1 to Ctrl+9 open the first nine chats. They count from the top of the list as it is, with its filter, also when it is scrolled. Held for a moment, Cmd or Ctrl shows the number of each one in place of its time, until it is let go: meanwhile each number stays with its chat, also when the list changes its order; with another key, as in Cmd+C, no number shows. Ctrl+Tab is the same key on a Mac. Twice, it comes back to where it was, and with no chat on screen it opens the last one seen. Neither does anything while a window, a menu or the settings are open.

An outline shows where the keyboard is after Tab or the arrows, until the next click. With the mouse nothing has one.

Two clicks beside a message answer it, and one on a quote goes to [its message](docs/conversation.md#reading).

At its foot, under the chats that are [put off](docs/snoozing.md), stand [the settings](docs/settings.md) and [what agents did](docs/agents.md). In a narrow window the list and the conversation take turns on screen. Going back to the list leaves the chat, whose row then says "Rascunho:" and is in its new place from the first moment, so nothing moves under the finger.

On macOS the window has no title bar: drag it, or click twice to zoom it, by the strip along its top. While another app is in front, the first press only brings the window forward. Its red button only hides it: the accounts stay on, and the Dock brings it back.

### The search window

Ctrl+K, or Cmd+K on a Mac, `/` or the magnifying glass of the list opens a window over everything, from anywhere but another window or while a voice message is being recorded, which goes on. It is the only search over the chats of the app. It finds chats, messages and actions, begins a chat with a [number](#a-number-in-the-search), and the list behind it keeps its filter and its place. Up and Down choose, Enter does it, and Esc, the same keys or a click outside close it with nothing done: the keyboard goes back to where it was, and a draft stays as it was.

- Empty, it shows the 8 chats with the newest activity, pinned or not, and then the actions.
- It finds chats by name or number, without regard to accents, whatever the filter of the list, also the archived ones and those put off, and says so on them. From two characters on, it also finds messages through the runtime's [`search`](../../docs/user/history.md), where accents count. Choosing a message opens its chat at that message.
- It looks in the accounts on screen: one, or all of them in Todas, where each result says its account. An account that does not answer and a search that failed are named.
- The first search reads every chat row of the account, page by page. They stay in memory for the next one, which shows them at once. If something changed in the account since, it reads all of them again behind what shows, because a new name of an old chat is seen in no other way; until then, "Procurando…" stands where nothing was found, and the actions go by the rows of the chat list. If nothing changed, it reads only the first page. An account that is turned off or removed leaves this memory; one without a connection shows what was there, and is named.
- First it shows 8 chats and 20 messages. "Mais conversas" and "Mais mensagens", a row at their end, show 50 more, and from then on others come as they are scrolled. It is a row, and not the scroll alone, so that the actions below stay near.
- While the message that was found is the one on screen, the window opens with the same search, at that message, to go on to the next one, until something else is typed there. Otherwise it opens empty.
- "Ações em" has what the menu of the open chat has: archive, pin, mute, mark as read or unread, copy the number. "Ir para" leads to "Mensagens favoritas", to the page of the agents, to the settings and to the other accounts. It never sends or deletes a message.
- Enter takes the first chat, number or message. It takes an action by itself only when none of these was found and none can still come.

#### A number in the search

A telephone number that is typed or pasted there stands below the chats, whole and as it was understood. Enter or a click on it opens the chat, or begins [a new one](docs/conversation.md#a-new-chat). `src/list/typed.ts` reads it:

- With or without `+55`, spaces, dashes, brackets, the zero and the carrier of a call; a `wa.me` or `api.whatsapp.com` link; or in the middle of a text, up to three.
- Without `+` or `00` it is of Brazil, with one of its area codes. A mobile without the ninth digit gets it. One without an area code, alone in the box, gets that of the account, in another color and with "DDD da conta".
- What is no whole number, or looks like a document, a postal code or a date, gives nothing.
- An account that has a chat with the number shows that chat, also when only the ninth digit differs. In Todas, each of the other accounts is a row, and only the chosen one asks.
- WhatsApp is asked once, on that Enter or click, and never while something is typed or pasted. "O WhatsApp não confirmou este número." is its "no", and "Não deu para saber agora." that no answer came. The app does not say that a number has no WhatsApp: that this "no" means it was not checked with a real account yet. Anything else done meanwhile, as another text or closing the window, takes the choice back, and the answer opens nothing.

Known limits:

- An answer that WhatsApp refused still counts as one in "Esperando você": a row of the list does not say that it failed, only the mark on it.
- Searching or opening the starred messages after something changed, choosing "Do agente", or scrolling to the end, reads every chat row, also the hidden ones, because such a chat can stand among them.

## Develop

Use the invented accounts, never a real one:

```sh
pnpm fictional   # serves two invented accounts and prints how to open the app and receive messages
pnpm fictional --large   # the first account gets 5,500 more chat rows, as a long-used one
pnpm verify      # every check but the end-to-end tests: web, bridge and app
pnpm e2e:build && pnpm e2e   # uses the built app as a person does, on Linux: see e2e/README.md
```

Type `!` orders in its terminal to see how the app takes a slow, refused, unconfirmed or lost send: `1 !uncertain`, `1 !normal`. It lists them when it starts.

| Path                                                   | What it is                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `crates/bridge`                                        | Accounts, SSH, sockets and the lists of allowed reads and actions. No Tauri                                                                                                                                                                                                                                                                                                                                            |
| `crates/fictional-server`                              | Two invented accounts behind real sockets, with the CLI's response shapes                                                                                                                                                                                                                                                                                                                                              |
| `src-tauri`                                            | The window and its commands, listed in `generate_handler!` of `src/main.rs`                                                                                                                                                                                                                                                                                                                                            |
| `src`                                                  | The interface; `src/list` is the chat list and its filters; `src/conversation` is one open chat, `src/media` what plays or shows in it, `src/actions` the menus and what they do, `src/emoji` the emoji to choose, `src/select` the choice of several messages, `src/finder` the search window, `src/peeking` the card of a chat that is not open, `src/forward` the window that forwards, `src/settings` the settings |
| `e2e`                                                  | [End-to-end tests](e2e/README.md): the built app, driven over the invented accounts                                                                                                                                                                                                                                                                                                                                    |
| `scripts/app-bundle.ts`                                | Puts the runtime and Node.js inside the app                                                                                                                                                                                                                                                                                                                                                                            |
| `scripts/app-dmg.ts`                                   | Makes the [disk image](docs/disk-image.md), signed and notarized                                                                                                                                                                                                                                                                                                                                                       |
| `scripts/update-files.ts`                              | Makes and checks what the app needs to [update itself](docs/updating.md)                                                                                                                                                                                                                                                                                                                                               |
| `scripts/app-release.ts`                               | Publishes [a version](docs/releasing.md)                                                                                                                                                                                                                                                                                                                                                                               |
| `scripts/emoji-data.mjs`                               | Makes the [file of the emoji](src/emoji/README.md) again                                                                                                                                                                                                                                                                                                                                                               |
| `scripts/cli-shapes.mjs`                               | Updates the response shapes from the CLI's fixtures                                                                                                                                                                                                                                                                                                                                                                    |
| `scripts/measure-macos.py`, `scripts/measure-linux.py` | Memory and CPU of a running app, with its WebKit processes: `python3 -I … PID [seconds]`                                                                                                                                                                                                                                                                                                                               |

# Plan

## Goal

One light window to follow and answer several WhatsApp accounts, which agents also operate through the CLI. It should show what WhatsApp Web shows and do what the CLI's [terminal interface](../../tui/README.md) does, use far less memory than one WhatsApp Web tab per account, and be easy to change.

## Decisions (owner, 2026-12-28)

- **One repository, separate installs.** The app lives in `apps/desktop`, with its own dependencies, lockfiles and checks. Installing the CLI downloads nothing of the app, and the reverse.
- **A companion of the CLI, not a product by itself.** Having the CLI installed somewhere, with the account paired, is a requirement. The app does not bundle the CLI, which is left for a second step, and does not upgrade a runtime. When an account cannot connect, it says which case it is, or that it cannot tell, and shows a command without running it, or a button for the few things that it does itself.
- **The accounts are managed in the app** (owner, 2026-12-29; the owner has not reviewed this text yet). Before, the app never wrote its accounts file and never started or stopped a runtime. Now the settings turn an account on and off, name it, remove it and add one with the QR or a code, and that counts at once. Opening the app turns on the active accounts of this computer; ending it turns off those that it turned on, but the ones set to go on. Closing only the window turns nothing off, and nothing starts with the computer. On another computer the app never turns anything on or off: turning an account off only takes it out of the app, and agents go on using it. Removing never deletes the local history, for as long as the owner has not decided otherwise, and takes an account out of the phone only when it is of this computer and the person asks, or the app itself made it ([accounts](accounts.md)).
- **Tauri 2.** The web side draws, Rust connects. The runtime can be on the same computer or on another one over SSH.
- **Nothing new in the runtime for the app alone.** What the app needs from the runtime becomes a normal CLI feature, useful for agents too. Media is a mode of `download` in the socket protocol, open to any client of the socket but without a command of its own, because the CLI's stdout is JSON ([decision](../../../docs/decisions.md#output-contract)); agents gain the details in `media` and downloads that no longer wait for ever.
- **Reading comes before acting.**
- **Actions are a closed list, apart from the reads, and happen at most once.** The bridge takes `send`, `react`, `forward`, `edit`, `delete`, `star`, `archive`, `mark-read`, `pin` and `pin-message` through a command of its own, checks each one, and never repeats one, also when the connection is lost. A failure says `sent: "no"` only when it is proven that nothing was done; the text then goes back to its box. Anything else is `unknown`, shown as "Não confirmada", and never offered again. Nothing shows as done before the runtime says so, except the three below. A file goes with `send-media`, a command apart: the bridge tells its type from its bytes, computes its hash, and sends one at a time per account without holding the texts. Giving it up before its last byte leaves, or a record that says `notSent`, proves that nothing was sent.
- **Archiving, marking read or unread and pinning a chat show at once** (owner, 2026-12-29; the owner has not reviewed this text yet), as in WhatsApp Web, before the runtime answers. The owner accepts that a chat leaves at once and, now and then, comes back with a notice. This is only for these three: an edit, a deletion, a reaction, a star and a pinned message still wait for the runtime ([details](conversation.md#menus)).
- **Voice messages are recorded in the app** (owner, 2026-12-29; the owner has not reviewed this text yet), in memory only, with pause and a way to hear them before they go. One never moves to another chat or account, and the microphone is open only while it records or the settings show its level ([details](conversation.md#voice-messages)).
- **“Todas” shows every account in one list, and joins nothing.** Each chat stays in the account that got it, and the answer leaves by that one ([decision](../../../docs/decisions.md)).
- **Drafts live in memory only.** WhatsApp keeps them between runs; writing messages to disk here would be another decision.
- **Notifications follow WhatsApp**: people and groups, with the text, which macOS then keeps on the disk; an account can hide it.
- **Audio transcription is built in**, from the [WhatsApp Audio Transcriber](https://github.com/gabrielMalonso/whatsapp-audio-transcriber) (MIT). It sends audio to Groq, so it runs on a click, for voice messages only; the text lives in memory, and the key in a private file ([details](media.md#voice-messages-in-words)); automatic transcription, if added, is off by default and chosen per account.
- **[The settings](settings.md) are of this app, on this computer.** They change how it looks and notifies, and nothing in WhatsApp. Without a choice, the app is as it was before them.
- **The look is steered by use**, so the theme stays in one place: `src/theme.css`. It started from the measures and colors of WhatsApp Web in its dark theme. **Since 2026-12-29 the look and the motion no longer have to follow WhatsApp**: they follow the owner's taste. What the app does still follows WhatsApp wherever the owner has not decided otherwise. The look the owner approved then: the chats in [blocks with a heading](../README.md#the-chat-list), the conversation loose over a darker window with a light drawing of our own behind it, and one color of the app, `--main`, from which come the open chat, the owner's bubbles, the counts, the filter in use and the send button. Squircle corners, the state of each account and the blue bubbles of agents stay. The icons are those of [Lucide](https://lucide.dev), copied into `src/list/icons.tsx`, only the ones in use and without a dependency (asked by the owner on 2026-12-29; he has not reviewed this text yet). An eye marks a chat read and a crossed one marks it unread, in the color of the icons beside them (chosen by the owner on 2026-12-29). [Each account can have a color of its own](settings.md#a-color-for-each-account), asked by the owner the same day (text not reviewed yet).
- **The letters are Hanken Grotesk, from a file of the app** (owner, 2026-12-29, to try in real use; the owner has not reviewed this text yet), so they are the same on macOS and on Linux. Nothing is drawn before they are there: the list measures its words to know which chats take two lines. Other alphabets and code keep the letters of the system. Going back is one change in `src/theme.css` ([where the file comes from](../src/fonts/README.md)).
- **The letters are one point larger than they were at first** (owner, 2026-12-29, who chose it in a sample, on a monitor of 1440 lines; the owner has not reviewed this text yet): messages and most text have 15 px, names 16, details 13 and the hour of a message 12. Only the letters and the height of their lines grew. Photos, buttons, spaces and widths did not, and neither did the title, the sign of an account and the emoji to choose.
- **The window has a zoom, as a browser** (owner, 2026-12-29; the owner has not reviewed this text yet): Cmd or Ctrl with +, − and 0, or [the settings](settings.md#zoom). The wheel never changes it, because that is easy to do without meaning to.
- **Every emoji is Google's, never the system's** (owner, 2026-12-29, who accepted some 13 MB more for it, and they are 15; the owner has not reviewed this text yet), so that the app looks the same on every computer. They are fonts of the app; [what the system still draws](../src/fonts/README.md#the-emoji) is listed there.
- **[A panel of emoji](conversation.md#emoji)**, in the text box and in the reactions (owner, 2026-12-29, who chose it in a mockup and has not reviewed this text yet). No package: the names and words come from Unicode, in a file made once by a script ([where from](../src/emoji/README.md)), which loads only when an emoji is looked for. An emoji is always its characters, and one component draws those to choose, so the font can change without touching the rest.
- **The list says who waits for an answer, and what agents answered**, which WhatsApp does not. Asked for by the owner on 2026-12-29, who has not reviewed this text yet. "Esperando você", after the pinned chats, has the people who wrote last, for 7 days; "Do agente" is a filter ([rules](../README.md#the-chat-list)). Both come from who wrote and never from what a message says, because a guess would hide someone who waits. The newest stands first: it is the order of the rest of the list, and the runtime tells only when the last message came, not since when the person waits.
- **A chat can be put off**, in this app and on this computer alone, as muting ([rules](snoozing.md)). Asked for by the owner on 2026-12-29, who has not reviewed this text yet. A message that comes brings it back before its time, so putting off never hides anything new. "Adiadas" stays at the foot of the list on screen, because the end of a list of thousands is never reached. At its time the chat stands near the top, in "De volta", until it is opened: by its own time it would come back where nobody looks. It is a block of its own, and not a place in "Hoje", because "Esperando você" can be long and stands before the days.
- **[Motion](motion.md) shows what changed, and nobody waits for it.** The owner approved it on 2026-12-29, seen in a sample, with three paces to choose in the settings: "Natural" at first, and "Discreto" on Linux. The owner has not reviewed this text yet.
- **The top of the list is one line**, asked for by the owner on 2026-12-29, who chose it in a mockup and has not reviewed this text yet: the filter is a small button with a menu below the name of the account, and the search is the window of Ctrl+K, which a magnifying glass opens. The list has no search box of its own: two searches with the same rules were one too many, and three rows of controls took the place of a chat and a half. The number of the account shows when its name is pointed at ([rules](../README.md#the-chat-list)).
- **Little text, more to see** (owner, 2026-12-29): no explanations inside the blocks or the menus. What needs one has it when pointed at, and for screen readers.
- **On macOS the window has no title bar of its own** (asked for by the owner on 2026-12-29; this text was not yet reviewed by them): all of it looks like one thing. The three buttons of the system stand over the top of the bar of accounts, which is 80 px wide there, with any [zoom](settings.md#zoom) up to 125%, and begins below them, and in full screen only the place above them goes away. The top of the accounts, of the list, of the chat, of its panel, of the settings and of an open photo drags the window, and two clicks there zoom it, whatever the Mac is set to do with them. On Linux the title bar is the one of the system, as before. The Rust side puts the classes `macos` and, out of full screen, `window-buttons` on the root element, `src/theme.css` has the measures, and `src/titlebar.ts` the mouse.
- **One scroll bar of our own, over what scrolls** (asked by the owner on 2026-12-29; he has not reviewed this text yet). It takes no room, so nothing moves with or without it. Only the thumb is drawn, faint, while something scrolls or the mouse moves over it; it can be dragged, and a click before or after it goes a page. The wheel, the trackpad and the keys scroll as the system does. `src/scrollbar.ts` draws it for every area, beside the area and so under any window or menu; its look is in `src/theme.css`.

### Spaces

Asked for by the owner on 2026-12-29, who chose the measures in a mockup; this text is not yet reviewed by the owner. Spaces go in steps of 4 px and live in `src/theme.css`. Use the one named for the place:

| Where                                                                       | Token                                              | px       |
| --------------------------------------------------------------------------- | -------------------------------------------------- | -------- |
| Edge of the window to a loose pane                                          | `--window-edge`                                    | 12       |
| The list to the conversation                                                | `--between-columns`                                | 12       |
| Where the title, filter, headings and blocks of the list begin              | `--column-edge`                                    | 4        |
| Edge of the conversation to its header and messages                         | `--pane-edge`                                      | 20       |
| Two messages of the same person                                             | `--between-same`                                   | 4        |
| When the person, or the day, changes                                        | `--between-people`                                 | 16       |
| Inside a bubble: above, beside, below its words                             | `--bubble-top`, `--bubble-side`, `--bubble-bottom` | 8, 12, 8 |
| Edge of a bubble to a photo                                                 | `--bubble-edge`                                    | 4        |
| Between parts of a message, when one is a box: quote, photo, card, reaction | `--bubble-parts`                                   | 8        |
| Between two lines of words, such as the name and the text                   | `--bubble-lines`                                   | 4        |

The last two look the same, because a line of words brings some space of its own. A box inside a bubble, such as a quote, stands 8 px from its edge. The hour of a message has letters of `--font-size-time` and stands on the baseline of the last line of the text.

## Shape

- **Bridge** (`crates/bridge`, Rust, no Tauri dependency): accounts, the system's `ssh` forwarding each control socket, the newline JSON protocol, the allowed commands, media files.
- **Shell** (`src-tauri`): window, permissions, commands and events over the bridge.
- **Interface** (`src`, React and TypeScript): accounts, chat list and conversation. List rules, guards and wording follow the terminal interface.
- **Fictional server** (`crates/fictional-server`): answers the same socket commands with invented accounts, for development, tests and screenshots.

## Steps

1. **Base**: project, checks, bridge, fictional server, connection state and unread count of each account.
2. **Reading**: chat list, filters, conversation, search.
3. **Acting**: first text, answers and drafts, then reactions, archive, read and unread, with the same guards and wording as the terminal interface.
4. **Media**: photos in the conversation, audio playing in place, documents and videos opened on a click. Then [sending files](conversation.md#photos-videos-audio-and-documents).
5. **Audio transcription** on a click.
6. **[Notifications](notifications.md)**, on macOS, and [the settings](settings.md): the color of the app, the rows of the list, and what notifies.

Memory with two accounts open is measured at each step.

## Operating systems

macOS and Linux are built and tested in CI. Windows is not supported. It would need:

- **A runtime elsewhere**: the CLI's runtime uses a private Unix socket with POSIX permissions, so it does not run natively on Windows. A Windows app would connect to a runtime on Linux or macOS over SSH, or in WSL.
- **Another end for the tunnel**: Windows' own `ssh` would have to forward a local TCP port or a named pipe to the remote socket. Any program of any user can open a local port, so that needs its own access check first. Whether that `ssh` can listen on a Unix socket was not checked.
- **Another way to end `ssh` with the app**: the bridge uses a terminal hang-up, which Windows does not have. A job object that ends its processes when closed is the likely equivalent.
- **Other checks for private files**: the bridge checks owner and mode; Windows has access control lists.

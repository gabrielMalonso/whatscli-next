# Notifications

While the app is open, also hidden or behind another window, a message that arrives in any account shows a notification of the system. The number on the Dock icon is how many chats are unread. For now, only on macOS.

Like WhatsApp, a notification says who wrote and what: the text in one line, or a photo, audio or file in few words, as the list does. In a group the title is the group's name and the text starts with the person. A mention is the name that the runtime knows for that person, or `@contato`, never a number; names are looked up for the first ten of a message. A runtime from before `mentions` does not say who is mentioned: then groups show `@contato`, and direct chats the text as it came. With several accounts, a line names the account. Clicking it brings the window forward and opens the chat, which [reads it](conversation.md#what-opening-a-chat-reads).

macOS asks for permission once an account is connected, and not as the app opens (owner, 2026-12-30): before the first account there is nothing to notify. Who has already answered is not asked again.

## What notifies

The rules are the terminal interface's ([its guide](../../tui/README.md)), with groups and the text, as the owner chose.

- **A message someone wrote just now**, which the runtime received live, in a chat of the main list. Not your own or an agent's, reactions, edits, deletions, votes, pins, calls, system notices, status posts or archived chats; not history or what waited for the runtime to reconnect; not a message stored more than 5 minutes after it was sent.
- **Not the chat on screen** while the window has the keyboard.
- **Not what came while the app could not read the journal for more than a minute**, such as while the computer slept. The number still counts it.
- **One notification for each chat**, with its newest message. It makes a sound and shows a banner only after 30 seconds without messages in that chat, or once you have seen it here; until then its text changes in silence. An edit changes its text in silence too.
- **It goes away** when the chat is opened here, when it is read or archived anywhere, and when its message is deleted, for everyone or only for you. All of them go when the app ends, or when it next opens after a crash.

## The number

It counts the unread chats of the main list, in all the accounts. When something is not known, such as an account that is down or more than 100 unread chats, `3+` means at least three, and `?` that none is known. It waits for every account when the app opens.

A chat [put off in this app](snoozing.md) does not count while it is away.

## Choosing what it says

`notifications` in the [accounts file](accounts.md), for each account:

| Value  | Notification                                  |
| ------ | --------------------------------------------- |
| `text` | Who wrote, and what. The same without a value |
| `name` | The person or group, and "Nova mensagem"      |
| `off`  | None. The number still counts the account     |

The person has the same choice, and more, for all the accounts together, in [the settings](settings.md) of the app. An account says the least of the two: with the text hidden in one place, the other does not show it.

**macOS keeps the notifications it shows in a database of its own on the disk, with their text.** `name` avoids that: then only the name is there. The owner accepted this exception to writing nothing of a received message to the disk ([decision](../../../docs/decisions.md#scope)). The app itself writes only [what was written here and did not go](conversation.md#what-was-written-outlives-the-app), and logs nothing.

System Settings › Notifications decides the rest: whether the app may notify, sounds, and whether the text shows while the screen is locked.

## In the settings

They are of this app, on this computer. Without a choice, it notifies as described above. The number on the icon never changes with them.

- **Notificações**: off, nothing notifies in any account, and what was on show goes.
- **Mostrar o texto**: off, only who wrote. The notifications on show, which can have a text, go too.
- **Som ao receber**: off, the banner still shows. Before macOS 12, it does not show while the window has the keyboard.
- **Grupos**: off, no group notifies, not even a mention of you.
- **Silêncio**: every day from one whole hour to another, by the clock of the computer, also past midnight, from 1 to 23 hours. It is a band over a day that goes from midday to midday: the mouse drags one end or all of it, and what goes out at one side comes in at the other. By the keyboard, each end moves with the arrows, and three hours with Page Up and Page Down. What arrives then is not notified later.
- **Conversas silenciadas**: the muted chats of every account and until when, with a cross that brings them back. Their names come from the runtime, because `muted.json` has none: while an account is down, it says so. With none, they are not there.

As with a muted chat, a notification that was there before a silence, or before groups were turned off, stays until it is read, and follows an edit without a sound.

## Muting a chat

"Silenciar notificações", in the menu of a chat, or "Silenciar" in [its details](conversation.md#the-panel), asks for how long: 8 hours, 1 week or always. "Reativar som das notificações" ends it. **It is of this app alone, on this computer**: WhatsApp, the phone and the runtime never hear of it, and a chat muted on the phone still notifies here.

- What arrives in a muted chat does not notify, and its row has a crossed bell. A notification that was already there stays until the chat is read, and follows an edit without a sound. It still counts as unread, in the list and on the icon.
- It is for the whole chat: both addresses of a person, in that account only.
- It works while the account is down, and nothing is asked of its runtime.
- `muted.json`, beside the accounts file and readable only by you, keeps the number of the account, the addresses of the chat and until when. What is over, and what is of an account that is no longer in the accounts file, goes when the app opens. A file that the app does not understand is left as it is: then nothing is muted, and muting says that it could not be kept.

## How it works

- `crates/bridge/src/news.rs` decides, from what `journal.rs` reads. `telling.rs` reads the messages, and `wording.rs` says them. It is on the Rust side because the page of a hidden window can be stopped by the system. It uses what each account already [hears of its journal](accounts.md#hearing-of-a-change), and reads more only when the journal moved, when a chat that was put off comes back, or when a read failed.
- `src-tauri/src/notify.rs` talks to macOS (`UNUserNotificationCenter`). It has all the code that Rust cannot check. Tauri's own plugin cannot replace, group or withdraw a notification there.
- `muted.rs` keeps the muted chats, and `news.rs` asks it before it reads what arrived, so it holds while the window is hidden.
- `preferences.rs` keeps what was chosen in the settings, and `news.rs` asks it as it tells each notification.
- The page only says which chat is on screen (`set_open_chat`) and which one to mute (`set_muted`), and hears which one to open. It has no permission over notifications.

With the window hidden, the first message after a quiet time notifies at once. While an account is busy, one can take 10 seconds, as any can with a runtime from before `waitMs`.

## Limits

- **Only an `.app` notifies**: macOS ends any other program that asks for it. `pnpm app` and the plain executable of `pnpm app:build` still show the number, not notifications. `pnpm app:bundle` makes the `.app`, WhatsNext, which is also the name that macOS shows in its settings, with the keys of [src-tauri/Info.plist](../src-tauri/Info.plist), without which the windows of the system, such as "Salvar", are in English. Sign it with `codesign --force -s -`; the one of the [disk image](disk-image.md) is already signed. Keep it out of temporary folders such as `/private/tmp`, where macOS refuses its notifications without a word. The permission stays when a new build with the same identifier replaces it.
- **A mention or an answer to you in a muted group does not notify**, though WhatsApp makes an exception for a mention. The app does not tell those from other messages of a group.
- Before macOS 12, a silent change shows a banner too.
- **Linux** has neither notifications nor the number yet. A click there probably needs an installed `.desktop` file.
- WhatsApp's marks, such as `*bold*`, show as they were typed.

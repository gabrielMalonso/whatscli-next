# Putting off a chat

"Adiar", in the menu of a chat and in [its details](conversation.md#the-panel), takes it out of the list until a time: one hour from now, 20:00 today while it is still to come, tomorrow at 9:00, or the next Monday at 9:00. **It is of this app alone, on this computer**: WhatsApp, the phone, the runtime and the agents never hear of it.

- The chat goes to "Adiadas", at the foot of the list in "Tudo", folded until you open it, the first one to come back at the top. The block stays on screen while the list scrolls, and does not show when it is empty.
- Open or folded, the block stays so in every account and the next time that the app opens. Folded, it still shows the chat that is on screen, when that one is away.
- It comes back at its time, or as soon as a message comes there, also in a group. A reaction does not bring it. An answer of yours or of an agent does not either.
- The [search window](../README.md) of Ctrl+K or Cmd+K offers both for the open chat, each time in a row of its own: "Adiar: amanhã, 9:00".
- "Trazer de volta", in the same menu, brings it at once. That and putting it off can be [undone for a moment](toasts.md).
- **At its time** it stands in "De volta", after "Fixadas" and before "Esperando você", with a clock on its row, the last one to come back at the top. Its place by time can be far down the list, where nobody would see that it is back. It does not become unread and does not notify.
- It leaves "De volta" when you open it in this app, and goes to its place by time, or to "Esperando você" when the person wrote last and the chat is unread. A message that comes, or archiving it, takes it out too. An answer from the phone or of an agent does not. One that nobody opens in 30 days goes to its place by itself.
- After "Trazer de volta" it goes straight to its place by time.
- **Unread**: while away it does not count, over the list, in "Não lidas" or on the icon, and neither "Não lidas" nor "Do agente" show it.
- **Notifications**: a message that comes brings the chat back and notifies, unless the chat is [muted](notifications.md#muting-a-chat). A notification that was already there stays.
- **Pinned**: it leaves "Fixadas", and goes back there, with the clock until you open it. In WhatsApp it is pinned all along, and takes one of the three places.
- **Archived**: an archived chat is only in "Arquivadas", also when it was put off before, unless something you wrote there did not go.
- **With something written there that did not go**, it stands in "Esperando você" and not in "Adiadas", with its clock, and is still put off: it counts and notifies as such. Without the text, it goes back to "Adiadas" as you leave it.
- **Search** finds it as always, and says "Adiada" there.
- It is for the whole chat: both addresses of a person, in that account only. It works while the account is down.
- The time is a moment, not an hour of the clock: in another time zone, the row says the hour there. After the computer slept, or its clock changed, the app sees within a minute that the time came. One that came while the app was closed is in "De volta" when it opens.

`snoozed.json`, beside the accounts file and readable only by you, keeps for each chat the number of the account, its addresses, until when, the ID of the newest message that had come, and when the chat last had activity: with these the app knows that someone wrote, and how far down the list to look. No text and no name. What came back and was opened goes at once. What came back more than 30 days ago, and what is of an account that is no longer in the accounts file, goes when the app opens. A file that the app does not understand is left as it is: then nothing is away, and putting off says that it could not be kept.

A runtime that does not say which message came last offers no "Adiar", because the app could not see that someone wrote.

`crates/bridge/src/snoozed.rs` keeps them, `src/snoozing` says what they mean for the list, and `news.rs` leaves them out of the number on the icon.

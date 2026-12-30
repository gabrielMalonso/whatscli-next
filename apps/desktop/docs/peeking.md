# Looking at a chat without opening it

With the mouse at rest on a chat of the list, a card beside the list shows its messages. Asked for by the owner on 2026-12-29, who chose the card in a sample, and that it stands out of the list; the owner has not reviewed this text yet.

## What it does not do

It marks nothing as read, changes nothing in the list, tells nobody, plays nothing and is not a visit to the chat. Of the runtime it asks only `messages` and, for the names, `contact`, which answer with what is stored there. It brings no file and asks the phone for nothing: a photo is sharp when the app has its file already, as after the chat was opened, and otherwise it is the few pixels that came with the message. Nor does it ask for a profile picture. `src/peeking/looking.test.ts` and `e2e/peek.test.ts` prove it.

## When

`src/peeking/peek.ts` has the rule, and its times:

- It opens after 0.6 seconds of rest. The messages are read halfway, so they are there by then; when they take over a second more, nothing opens.
- With one open, another row takes its place almost at once.
- It goes soon after the mouse leaves the row, with time to get to the card, to scroll it. The row looks as under the mouse meanwhile.
- A press, a scroll of the list, a key, a drag or another window closes it. After a press on a row, nothing opens there until the mouse goes elsewhere, nor on a row that comes under it before the hand moves. Only a mouse that moved counts, not rows that move under it, and the list that the app scrolls to stay in its place closes nothing.
- Not for the chat that is open, nor with the mouse on the buttons of a row, nor while a menu or a window is open.
- In a narrow window the list has all the room, and there is no place out of it: nothing opens.
- **Space**, in the list, shows the chosen chat at once, and hides it. The arrows then take it along, and Esc closes it. Only this way does a screen reader say it.

A click on the card opens the chat, as one on its row. Nothing else in it answers, not even a link.

## What it shows

- The messages that wait, whole, with what the account sent between them, up to a page of 100. When the runtime only knows that there are at least so many, it shows those. Without any, or when nobody knows how many, the last five. The end is in sight, and the rest scrolls.
- Only bubbles, smaller than in the conversation: who wrote, in a group; what is quoted; "Encaminhada"; what is left of a deleted one. A video has its preview and length, an audio its drawing and length, and its words only if they were asked for before; a sticker with a sound has its speaker; a document has its name. No ticks, reactions or days.
- In "Todas" and in "Adiadas" too, each chat in its account and in its color.
- The last 30 chats that were looked at stay in memory, until something changes in their account. While an account has no connection, that is all that shows.

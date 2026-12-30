# Toasts

What the app says of an action, such as "Conversa arquivada", with "Desfazer". Asked for by the owner on 2026-12-29, who has not reviewed this text yet. The notices inside the list and the conversation are something else, and stay there. The code is in `src/toasts`, and what is said, and when, in `src/actions`.

## What one says

- **A drawing for each kind**: done, attention, error and on its way. Attention is for what was not confirmed or did not end as asked, and an error for what was refused.
- **Few words.** The name of the chat stands below them only when another toast has the same words.
- **Another thing to do** can stand in the place of "Desfazer", such as "Mostrar" of [a download](media.md#a-saved-file). It is done once, and the toast goes with the click.
- **What takes several steps** changes its words in place, as "Baixando 2 de 5…" of [several files](media.md#several-files).
- **"Desfazer" is a word** in the color of the app, and all the end of the toast is its button.
- **With the chats of several accounts in one list**, the picture of the account stands before the words, with the drawing on its corner, and "Desfazer" has the color of the account. Its name is there for the mouse and for a screen reader.
- Those of an account show while it is on screen, also over the settings. Those of the app itself always do.

## How long

- **What was done** passes by itself: 6 seconds with something to do, and 2.5 without.
- **The time stops** while the mouse or the keyboard is on them, while one is dragged, and while the window is not the one in use. Each then goes on with what it had left.
- **A problem stays** until it is closed, with the X or by dragging it.
- **"Desfazer" goes** with its toast once it is worth nothing: the same chat, message or sticker was changed again, the chat was opened when it was marked unread, a message came that the app has read, or the account was turned off.

## Where

- **Over the end of the list**, above the [audio that plays elsewhere](media.md#an-audio-out-of-its-conversation) and the chats that are away, open or not, while those take up to a third of the list (`src/toasts/place.ts`). Over more of them it stands where it was while they were folded, and not at the top of the window. In a window with one pane, or a chat that was opened from the page of the agents, the conversation has no list beside it: they come from above, below the header, what the conversation says under it and the pinned message, unless the panel is over it. So they never cover the text box or the last message.
- **The last one is in front**, with up to two showing behind it. The mouse or the keyboard on them shows them all.
- **Over everything**, also a menu, a window or an open photo, which a click on them does not close. For a menu that opens where they stand they make room. The keyboard stays where it was. With Tab they come last, and it goes back when the one that had it goes.
- **Dragged** to a side, or to the edge that they came from, one goes. What quotes a text that was not sent is dragged by its drawing, so that the text can be selected.

## Why no library

They look and behave as those of [Sonner](https://sonner.emilkowal.ski) (MIT), which gave the measures of the pile and of the drag. The package itself puts a `<style>` in the page, which the content policy refuses, and it would bring 33 kB of JavaScript with its own colors, corners and times to take out.

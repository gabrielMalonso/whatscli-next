# Motion

What moves shows what changed: a menu grows from the click that opened it, and a photo from its bubble. Nothing moves by itself but an audio that plays, and nothing waits for a movement: the keyboard, a click and the next action work from the first frame.

Times, distances and curves are in `src/theme.css`, for three paces. The person chooses one in the [settings](settings.md): "Discreto", "Natural" or "Solto". The first choice is "Natural" on macOS, and "Discreto" on Linux, where WebKitGTK can draw fewer frames. Who asked the system for less motion has only quick fades, whatever the pace.

## Rules

- Only `transform` and `opacity`, which do not lay out the page again, but for the bubble of an audio, below. A photo also changes its `clip-path`, because the small one is cut, with its own corners.
- What closes leaves the document at once. `leave`, in `src/motion.ts`, puts a picture of it there to fade, which takes no click, focus or name.
- A photo that opens grows from the small one of its message, and goes back to it, in the conversation or in the panel (`src/media/grow.ts`). It is the same photo, so the small one hides meanwhile. When the small one is not on screen, or the file is still to come, it only shows and fades.
- An enlarged photo follows a pinch or a drag at once. Each step of the wheel, a key or two clicks take it there in a moment, in the time a photo takes to go back, and never past its place (`src/media/enlarge.ts`). With less motion it is there at once.
- The panel beside the chat takes its room at once, because each message would be laid out again in every frame of a room that grows; only what is in it comes from the side. Its search grows from the button of the chat, and goes back to it (`src/panel/moves.ts`). Another page of the same panel only shows.
- Ctrl+K comes down a little, and what it was fades as a menu does. Its results do not move: they change with each letter.
- Another chat is there at once, whole, and only its last steps are drawn: it comes from below when it is below in the list, and from above when it is above (`src/list/way.ts`). It only shows when the list does not have both. The whole area moves, never a message, because the place in the conversation is measured from it. A section of the settings does the same.
- At the end of the conversation, a new message grows a little from its corner, and what is above goes up to make room, also when the next one comes before that ends (`src/conversation/arrive.ts`). What is above comes from near, however tall the message is, or the top would be empty for a moment. Whoever reads further up sees nothing move. When so many come that nothing of what was there is left on screen, nothing moves either.
- The words of an audio open and close with its bubble (`src/conversation/unfold.ts`). The row has its new height at once, and the scroll its new place; only then the bubble goes there from the height it had, with the rows below on its edge. They move by `top`, not by `transform`: WebKit can draw a `transform` by a clock of its own, and it leaves that edge when the page is late. No row changes its size, so little is laid out again in each frame, and nothing measures a place while it moves: a scroll, a new message or another size ends it. The words show one after the other, by their color, because a layer for each one would be slow. What closes is a picture, as everywhere.
- An audio grows a little where it plays and under the mouse, and there it moves while it plays. This is the only thing that moves by itself, and only on screen.
- Going to a message of the open conversation, from a quote, a pinned message or the panel, is there at once, and only the last steps are drawn: from above for an older one, and from below for a newer one. The color that shows which one it is does not move.
- A reaction jumps out of its message when the message had none. It does not when the message only comes back to the screen.
- The two parts of the settings come from their own sides, and go back there.
- In the list, a chat that is archived, or that takes another place, does so with the click: the others slide to close or make its room, and what left fades under them (`src/list/moves.ts`). Another change can come before that ends, and each row goes on from where it is. Only the rows near the screen move, and only when chats change places: not as more of the list is read, nor for who has scrolled down, whose rows stay where they are. Another filter only shows its chats. The rows and the headings have the color of the window behind them, so what passes over another hides it, and a block is cut where the heading below it is.
- The scroll bar does not move by itself. It is measured again when its area stops (`src/scrollbar.ts`).
- What is being drawn smaller or moved is measured by its own size (`offsetWidth`), not by `getBoundingClientRect`.
- No library: CSS animations, and the Web Animations API where a place has to be measured.

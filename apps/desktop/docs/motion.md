# Motion

What moves shows what changed: a menu grows from the click that opened it, and a photo from its bubble. Nothing moves by itself, and nothing waits for a movement: the keyboard, a click and the next action work from the first frame.

Times, distances and curves are in `src/theme.css`, for three paces. The person chooses one in the [settings](settings.md): "Discreto", "Natural" or "Solto". The first choice is "Natural" on macOS, and "Discreto" on Linux, where WebKitGTK can draw fewer frames. Who asked the system for less motion has only quick fades, whatever the pace.

## Rules

- Only `transform` and `opacity`, which do not lay out the page again. A photo also changes its `clip-path`, because the small one is cut, with its own corners.
- What closes leaves the document at once. `leave`, in `src/motion.ts`, puts a picture of it there to fade, which takes no click, focus or name.
- A photo that opens grows from the small one of its message, and goes back to it, in the conversation or in the panel (`src/media/grow.ts`). It is the same photo, so the small one hides meanwhile. When the small one is not on screen, or the file is still to come, it only shows and fades.
- What is being drawn smaller or moved is measured by its own size (`offsetWidth`), not by `getBoundingClientRect`.
- No library: CSS animations, and the Web Animations API where a place has to be measured.

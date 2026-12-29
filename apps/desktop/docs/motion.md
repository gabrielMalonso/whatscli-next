# Motion

What moves shows what changed: a menu grows from the click that opened it. Nothing moves by itself, and nothing waits for a movement: the keyboard, a click and the next action work from the first frame.

Times, distances and curves are in `src/theme.css`, for three paces. The person chooses one in the [settings](settings.md): "Discreto", "Natural" or "Solto". The first choice is "Natural" on macOS, and "Discreto" on Linux, where WebKitGTK can draw fewer frames. Who asked the system for less motion has only quick fades, whatever the pace.

## Rules

- Only `transform` and `opacity`, which do not lay out the page again.
- What closes leaves the document at once. `leave`, in `src/motion.ts`, puts a picture of it there to fade, which takes no click, focus or name.
- What is being drawn smaller or moved is measured by its own size (`offsetWidth`), not by `getBoundingClientRect`.
- No library: CSS animations, and the Web Animations API where a place has to be measured.

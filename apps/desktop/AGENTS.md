# Working on the desktop app

The [root rules](../../AGENTS.md) apply here too. Read the [plan](docs/plan.md) before changing behavior: changing one of its decisions needs the owner's approval and an update there in the same PR.

## Invariants

- The app is a client. It never opens a WhatsApp connection, reads a runtime's SQLite file, or starts, stops, restarts or upgrades a runtime.
- One runtime per account. The app shows many and never mixes their data: every message, draft, action, cache entry and notification carries its account.
- The Rust side owns SSH, sockets and files, and accepts only two explicit lists of socket commands, one that reads and one that acts, besides `download` and `send-media`, which carry a file and have a module of their own. The web side never gets a general shell, file system or network permission.
- Opening a chat marks nothing read and sends nothing. Only Enter, the send button, which also sends the voice message that is in place of the text, an emoji of a message's menu, and the account's own line in the list of who reacted, which takes its reaction off, send, only a chat's menu, the same items in the search window (Ctrl+K), or the buttons of its row archive it or mark it, with "Desfazer", and only its menu or that window pins, with "Desfazer" after an unpin. A message is pinned for everyone only by its window, and unpinned only by "Desafixar" in its menu or in that of the bar of pinned messages; with four, the window names the one it takes out. Opening a menu, or the window that forwards, does nothing: there too only Enter in its text and its send button send. A message is deleted only by the buttons of the question, and edited only by Enter or the button of its window.
- Every action has one key, never reused, and is never repeated when the result is uncertain: the app does not even offer it. A text goes back to its box only when the bridge says `sent: "no"`. Archive and read marks always name the newest message on screen.
- A text goes to the address its chat was opened with, and an answer to the address that stores its message. A draft never moves to another person, chat or account. A message is forwarded only to chats of its own account.
- Unknown is shown as unknown. Never merge two chats without a mapping the runtime calls known.
- Message text, names and files are untrusted input. No remote content, no HTML from messages.
- What the app needs from the runtime becomes a normal CLI feature, useful for agents too, never something for the app alone.

## Privacy

- Develop and test only against the fictional server. Never connect a test to a real runtime, socket or data directory, and never put real names, numbers, messages, screenshots or account settings in code, tests, commits, PRs or logs.
- The microphone opens on a click to record, and stays open only while the chat on screen shows that it records. The section "Áudio" of the settings also opens it, only while its level is on screen in a visible window. What is heard there is not kept, and what was recorded stays in memory only. The window may ask for nothing else that the system guards: `test/guards.test.ts` says so.
- Files of messages stay in memory only, with a ceiling, and leave with the chat, the account's connection or the app ([media](docs/media.md)). Nothing of a message is written to disk unless the person asks: with "Salvar", in the place they choose, or on macOS with "Open with Preview" in Apple's PDF viewer, which leaves a copy in the system's temporary folder until the app ends ([decision](../../docs/decisions.md)). The app itself never opens a saved file. What macOS keeps of a [notification](docs/notifications.md), with its text, is the other exception the owner chose.
- Nothing leaves for the internet except one voice message at a time, to Groq, on a click ([media](docs/media.md#voice-messages-in-words)). Only `crates/bridge/src/transcription.rs` talks to it. Tests use a fictional Groq; never ask for, read or test with a real key.

## Checks and style

- `pnpm verify` runs every check but the [end-to-end tests](e2e/README.md), which CI runs on Linux. Run them when a change touches scrolling, layout, focus, the connection or sending. It is separate from the CLI's, and so are the dependencies: nothing here is installed or checked from the repository root. `test/guards.test.ts` lists exactly what the window may load and call: a change that opens more updates the list in the same PR.
- Interface text in Brazilian Portuguese; code, docs and commits in simple English.
- Behave like WhatsApp Web wherever the owner has not decided otherwise: when in doubt, do what it does. A decision of the owner always wins, even against WhatsApp; the ones made are in the invariants above, the [plan](docs/plan.md) and the root [decisions](../../docs/decisions.md).
- The look and the motion need not follow WhatsApp: they follow the taste of the owner, who approves them (owner, 2026-12-29). The rule above is for what the app does. Colors, letters, corners and measures come from `src/theme.css`, never from literals in components; `test/guards.test.ts` refuses the first three, and text too faint to read. What has the color of the app takes it from `--main`, which the person chooses for the app and for each account: text must stay readable in each color that the same test lists, and the bubbles of agents stay blue. Every corner is a squircle, with common corners that look like one where the web view draws none (WebKitGTK); only what turns is a circle, and nothing is a pill. No logo, icon, font or file of WhatsApp.
- Little text, more to see (owner, 2026-12-29): a clear icon is enough, and no sentence explains the obvious. Each icon keeps its whole name for a screen reader and under the mouse. An error, or the risk of losing something, is still said in words, and short.
- Lightness is a feature: justify each dependency, and measure memory and idle CPU when a change can affect them.

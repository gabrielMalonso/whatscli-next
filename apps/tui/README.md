# Terminal interface

`whatscli-tui` shows a running account the way WhatsApp Web does: chats on the left, bubbles on the right, a text box below. It is for the account's owner; agents keep using the JSON CLI. It is one more client of the runtime's private socket: it never starts, stops or reconnects a runtime, and closing it changes nothing.

```sh
# In a clean clone, from the root of the repository
pnpm install --frozen-lockfile --ignore-scripts
pnpm --dir apps/tui install --frozen-lockfile --ignore-scripts
pnpm --dir apps/tui build

node apps/tui/dist/apps/tui/src/tui-cli.js --account example
node apps/tui/dist/apps/tui/src/tui-cli.js --account example --ssh linux-host   # runtime on another machine
pnpm --dir apps/tui demo                                                        # fictional account, no connection
```

It is not part of the CLI, which neither installs nor builds it. It uses some of the CLI's modules from the same checkout and compiles its own build of them, so the first install is needed and the CLI's own build is not. After updating the checkout, repeat these commands.

- `--account`, `--data-dir`, `--expect-account` and their `WHATSCLI_*` variables work as in the CLI.
- `--ssh HOST` runs `ssh` with your existing configuration and keys (no password prompt), forwards only that account's control socket to a private temporary directory, reconnects if the link drops, and closes with the program. `--account` resolves to the Linux state directory of `HOST`; otherwise give an absolute `--data-dir` there.
- It needs a terminal with 24-bit color and a Nerd Font for the icons. Below 96 columns it shows one pane at a time.

## Colors and marks

- **Gray**: received. **Green**: sent by you, here or on another device. **Blue, `agente`**: the runtime recorded the send under a `--key` that did not come from this program.
- Ticks: one is sent, two are delivered, two in blue are read. "Não confirmada" means the result is unknown: check on the phone, because it is never sent again automatically.
- The "Agentes" panel lists what agents sent, archived or marked, newest first, with the evidence so far. Agents that only read leave no entry, and refused commands are not recorded.

## The chat list

It follows WhatsApp Web's main list, over what the runtime stored:

- Chats with no stored message from a person, such as those holding only the encryption notice from history sync, and status posts are hidden from every filter and from search.
- When a person's PN and LID chats have a proven mapping and are both in the list on screen, only the one with the newest activity is shown. The runtime already joins such a pair into one chat with the whole history, so this applies only to a runtime that still lists both; the interface itself never merges histories, unread states or drafts. "outra conversa deste número" in the header opens the other one, once any filter or search has read it, with a green dot when that one is unread. A chat whose other half is archived, or does not match the filter, is listed on its own.
- A green dot is a chat known to be unread without a known number of messages. "Não lidas 3" counts the chats that filter lists, and has no number when there are too many to read at once or none.
- When the newest activity is a reaction, the preview names its emoji and message only if one of the chat's latest messages lists that person's reaction at that time. Otherwise it says "atualizou uma reação", which can also be a removed reaction. A reaction the runtime sent, from here or by an agent, is no activity and leaves the row as it was.
- Phone numbers are grouped for display; search still finds them by digits. A LID without a name stays as its raw identifier, in gray.

## Search

Ctrl+K or `/` searches as WhatsApp Web does, in every chat whatever the filter:

- **Conversas**: chats by name or number. Accents and case do not matter.
- **Mensagens**: message text and captions, newest first, from the runtime's own [`search`](../../docs/user/history.md#reading-messages-messages-search). Case does not matter but **accents do**: `manha` finds the contact "Manhã", not a message that says "manhã". Archived chats' messages appear marked "arquivada".

Messages are searched from 2 characters on, once typing rests for a quarter of a second; spaces around the text do not count. More results load on scrolling. They are a snapshot: type again to include what arrived since.

Up and Down open chats as they go, but only choose a message: Enter or a click opens it. Its exact chat opens at that message, highlighted for a moment, and nothing is marked read. Older history is read as needed, up to about 2000 messages back; when the message is not reached, the chat opens anyway and the notice says why.

## Window title and notifications

The window title is the account and the number "Não lidas" shows, such as `(3) example · WhatsApp`, without a number when the filter has none.

While the program is open, a new message in a direct chat sends a desktop notification with the contact's name, or number, and "Nova mensagem". It never carries the message text. `--no-notifications` turns notifications off and keeps the title.

- It is only a terminal sequence, so it also works over SSH: OSC 777, which [Ghostty](https://ghostty.org/docs/config/reference#desktop-notifications) shows when `desktop-notifications` is on (its default) and macOS allows it. Ghostty shows none while its own window and split have the keyboard. Terminals without OSC 777 show nothing, and neither does a tmux in between.
- **What notifies**: a message the runtime received live. Not groups, status posts, your own or agents' sends, reactions, edits, pins, calls or system notices; not history sync or what WhatsApp delivers after the runtime reconnects; not a message stored more than 5 minutes after it was sent. A message still waiting for its content notifies when the content arrives.
- **Archived chats** notify only if the message brings them back to the main list. The runtime does not know which chats are muted, so a muted direct chat notifies too.
- **The open chat** does not notify while the terminal reports that its window has the keyboard.
- **Bursts**: arrivals wait 2 seconds, and several chats become one "3 conversas com mensagens novas". A chat notifies again only after 30 seconds without a message, or once you have read it here, and notifications are at least 10 seconds apart.
- If the program cannot read the runtime for more than a minute, such as while the computer sleeps, what arrived meanwhile does not notify. The title still counts it.

To try it without an account, open the demo and switch to another window; a fictional message arrives after 8 seconds:

```sh
pnpm --dir apps/tui demo --new-message
```

On exit the title is cleared, or restored where the terminal can keep the previous one. Ghostty cannot, so your shell's next prompt sets it.

## Menus

Right-click a chat in the list, or the header of the open chat, or press `m` in the list:

- **Marcar como lida / Marcar como não lida**. This changes the chat for you on every device. It sends no read receipt: the contact does not see blue ticks.
- **Arquivar / Desarquivar**.
- **Copiar número**, only when the chat's phone number is proven.

Right-click a message:

- **👍 ❤️ 😂 😮 😢 🙏** reacts to it. Click one, or move with Left and Right and press Enter. [The other person sees it](#reactions).
- **Responder** quotes it above the text box; `✕` or Esc cancels. The quote stays with the chat, like its draft, and a refused send keeps both. It is offered only where the runtime can quote: text or a caption, not your own messages in a LID chat, and not a phone-number chat known to continue in a LID chat.
- **Copiar texto**.

### Reactions

- The account's current reaction is marked in green in the row, and choosing it again removes it. Another emoji replaces it. A current reaction outside these six is not marked, and is removed on the phone or with the CLI.
- Only an emoji's own four cells send. Opening the menu, moving over the row, its border and a click that closes the menu send nothing. Typing or pasting while the menu is open clears the highlight, so the next Enter sends nothing either.
- The row is offered only where the runtime could accept it: not for system notices, deleted, unreadable or still sending messages, and not in a phone-number chat known to continue in a LID chat. The runtime can still [refuse](../../docs/user/sending.md#reactions-react), and the notice says why. A runtime older than `react` is named as such.
- Until the runtime answers, the bubble says "reagindo…" or "removendo…" in gray, without the emoji. The reaction itself changes only when the runtime reports it accepted, for up to 5 seconds of waiting.
- Without that acceptance the notice says "Sem confirmação ao reagir. Confira no celular.", and it is never sent again. If the acceptance comes later, the bubble still changes, for an old message once the chat is opened again.
- A second reaction to the same message is refused while the first is on its way.

### Archive and read marks

An archive or read mark acts on that exact chat, never on the person's other chat, and only if no message arrived after the one on screen when the menu opened. If one did, or a message is still waiting for its content, nothing changes and the notice says why ([guard](../../docs/user/chat-state.md#guard-against-new-incoming-messages)). An unconfirmed action is never repeated. The list shows what was last asked for, here or by an agent, while [WhatsApp's own answer](../../docs/user/chat-state.md#feedback-pending-state-and-observations) is pending.

### Copying

Copying uses the terminal's clipboard sequence (OSC 52), also over SSH; some terminals and tmux need it enabled. Some terminals keep the right click for themselves: use `m`.

## Keys

| Key                       | Action                                                    |
| ------------------------- | --------------------------------------------------------- |
| Up, Down                  | Choose a chat or result; in the text box, move or scroll  |
| Enter                     | Open the chosen chat or message; in the text box, send    |
| Shift+Enter or Alt+Enter  | New line (Ctrl+J where the terminal does not report it)   |
| Esc, Tab                  | Back to the list; switch between list and text box        |
| Ctrl+K or `/`             | Search chats and messages                                 |
| `m`                       | Menu of the chosen chat; arrows, Enter and Esc work in it |
| `1` to `3`                | All, unread, archived (in the list)                       |
| Page Up, Page Down, wheel | Scroll; older messages load at the top                    |
| Ctrl+O                    | Agents panel                                              |
| `q`, Ctrl+C               | Quit (`q` in the list)                                    |

The mouse works on chats, filters, search, the text box and the panel. Hold Shift to select text.

## Limits

- Opening a chat never marks it read, here or for agents. Only the menu or an explicit `read` does.
- Text only: media appears as a labeled line, and files, and reactions with other emoji, still need the CLI or a phone.
- PN and LID chats stay separate, even when the list shows one row. A message sent to a phone number on a [proven route](../../docs/user/sending.md) is stored in the LID chat.
- Each second it reads the latest journal entry, and reloads the chats, messages and agent actions only when that changed, or every 15 seconds. With [observability](../../docs/operations/observability.md) enabled, the runtime logs these requests with the agents', within the same size limit.

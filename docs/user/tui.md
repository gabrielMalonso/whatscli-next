# Terminal interface

`whatscli-tui` shows a running account the way WhatsApp Web does: chats on the left, bubbles on the right, a text box below. It is for the account's owner; agents keep using the JSON CLI. It is one more client of the runtime's private socket: it never starts, stops or reconnects a runtime, and closing it changes nothing.

```sh
pnpm build
node dist/src/tui-cli.js --account example
node dist/src/tui-cli.js --account example --ssh linux-host   # runtime on another machine
node dist/test/fixtures/tui-demo-cli.js                       # fictional account, no connection
```

- `--account`, `--data-dir`, `--expect-account` and their `WHATSCLI_*` variables work as in the CLI.
- `--ssh HOST` runs `ssh` with your existing configuration and keys (no password prompt), forwards only that account's control socket to a private temporary directory, reconnects if the link drops, and closes with the program. `--account` resolves to the Linux state directory of `HOST`; otherwise give an absolute `--data-dir` there.
- It needs a terminal with 24-bit color and a Nerd Font for the icons. Below 96 columns it shows one pane at a time.

## Colors and marks

- **Gray**: received. **Green**: sent by you, here or on another device. **Blue, `agente`**: the runtime recorded the send under a `--key` that did not come from this program.
- Ticks: one is sent, two are delivered, two in blue are read. "Não confirmada" means the result is unknown: check on the phone, because it is never sent again automatically.
- The "Agentes" panel lists what agents sent, archived or marked, newest first, with the evidence so far. Agents that only read leave no entry, and refused commands are not recorded.

## Keys

| Key                       | Action                                                       |
| ------------------------- | ------------------------------------------------------------ |
| Up, Down                  | Choose a chat; in the text box, move between lines or scroll |
| Enter                     | Write in the chosen chat; in the text box, send              |
| Shift+Enter or Alt+Enter  | New line (Ctrl+J where the terminal does not report it)      |
| Esc, Tab                  | Back to the list; switch between list and text box           |
| Ctrl+K or `/`             | Search chats by name or number                               |
| `1` to `4`                | All, unread, groups, archived (in the list)                  |
| Page Up, Page Down, wheel | Scroll; older messages load at the top                       |
| Ctrl+O                    | Agents panel                                                 |
| `q`, Ctrl+C               | Quit (`q` in the list)                                       |

The mouse works on chats, filters, search, the text box and the panel. Hold Shift to select text.

## Limits

- Opening a chat never marks it read, here or for agents. Only an explicit `read` does.
- Text only: media appears as a labeled line, and files, replies, reactions, archive and read marks still need the CLI or a phone.
- PN and LID chats stay separate. A message sent to a phone number on a [proven route](sending.md) is stored in the LID chat.
- Each second it reads the latest journal entry, and reloads the chats, messages and agent actions only when that changed, or every 15 seconds. With [observability](../operations/observability.md) enabled, the runtime logs these requests with the agents', within the same size limit.

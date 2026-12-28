# The conversation

`<Conversation account jid messageId />` in `src/conversation` shows one chat and keeps itself up to date. It only reads: it asks the runtime for `messages`, `chat`, `contact`, `status` and `events`, and nothing that marks or sends. Its rules and wording follow the CLI's terminal interface ([its guide](../../tui/README.md)).

## What it shows

- **Gray** is received. **Green** is the owner's, from here or another device. **Blue, `agente`**, is a message the runtime recorded under a send key, except those of the terminal interface, which are the owner's. Until every recorded send was read, the header says that this is not known yet.
- **Ticks**: one is sent, two are delivered, two in blue are read. A clock is still sending, and an exclamation mark failed.
- **Names**: the saved name, else the business name, else the name people gave themselves, marked `~`. Otherwise the phone number, or "Contato sem nome": a number is never guessed from a LID, and the raw identifier is not shown. A number with contradictory evidence says "número em conflito".
- **Formatting**: `*bold*`, `_italic_`, `~strikethrough~`, code, lists and quotes. Links are text and do not open.
- **Media**: a line with the kind, the file name and the size, above its caption. The media step goes inside `Attachment` in `Row.tsx`.
- **System events** in a row are one line, "Atualização da conversa". Reactions, which show on their message, and other internal messages have no row.

Message text is untrusted: it is parsed to a tree and drawn as text, never as HTML, and characters that are invisible or reorder text are removed.

## Reading

- It opens at the newest 100 messages, and reads 100 older ones when scrolling gets near the top.
- With `messageId` it goes back up to 20 pages, about 2000 messages. When the message is not reached, or has nothing to show, it says so and stays at the newest.
- It reads again when the bridge says that the account changed: the newest page, more until something known, and the page on screen. There are no timers.
- At the end it follows new messages, and stays there when the window changes size. Elsewhere it keeps the place, and a button goes to the newest ones.
- Each account keeps its open chat, with the messages read and the place, while another account is on screen. It reads nothing meanwhile, and reads again when it is back.
- A proven person's two chats are one conversation in the runtime, which answers for both under either JID, so the history is read once and `linkedPeer` never. While `chat` answers with `joined`, both JIDs in it are the same open chat here. A message keeps the `jid` it is stored under, which quoting, reacting and downloading will need. An older runtime sends no `joined`, and each JID is then its own chat.

## Speed and memory

Only 120 to 300 rows are in the document; `window.ts` chooses them and `Scroller.tsx` keeps the place while rows come and go, since WebKit has no scroll anchoring. All the messages read stay in memory until another chat is opened in that account. Contact names and the keys of recorded sends stay for each account.

## Limits

- **Edited messages** show their current text without a mark. The runtime says that a message was edited only when it does not have the original.
- **Duration of audio and video**: the runtime does not give it.
- A photo, a file or a poll shows only what the runtime projects as text: the content of polls, places and events is not there.
- "Hoje" and "Ontem" change with the next message or change, not at midnight.
- Messages that a history sync adds in the middle of what is already loaded, neither among the newest nor near what is on screen, show only when the chat is opened again.
- WebKit keeps the memory of a closed chat for the next one instead of returning it to the system.

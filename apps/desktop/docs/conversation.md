# The conversation

`<Conversation account jid messageId />` in `src/conversation` shows one chat and keeps itself up to date. Reading asks the runtime for `messages`, `pinned-messages`, `chat`, `contact`, `status` and `events`, and marks nothing. The actions are `send`, when the person presses Enter or the button, `send-media`, when they send the files they chose, and `react`, `forward`, `pin-message`, `star`, `edit` and `delete`, from a message's menu. Its rules and wording follow the CLI's terminal interface ([its guide](../../tui/README.md)).

## What it shows

- **Gray** is received. **Green** is the owner's, from here or another device. **Blue, `agente`**, is a message the runtime recorded under a send key, except those of this app and of the terminal interface, which are the owner's. Until every recorded send was read, the header says that this is not known yet.
- **Ticks**: one is sent, two are delivered, two in blue are read. A clock is still sending, and an exclamation mark failed.
- **Names**: the saved name, else the business name, else the name people gave themselves, marked `~`. Otherwise the phone number, or "Contato sem nome": a number is never guessed from a LID, and the raw identifier is not shown. A number with contradictory evidence says "número em conflito".
- **Mentions** show a name in blue, in place of the number or LID the text carries, also in quotes, in the list, in a search and in what "Copiar" copies. Who is mentioned comes from the message's `mentions`; other numbers stay as written. Without a name it is the phone number, when one is known, or "@Contato sem nome", and the account itself is "@Você". An older runtime does not say who is mentioned: there, 14 digits or more after an `@`, longer than a phone number, count as a LID.
- **Formatting**: `*bold*`, `_italic_`, `~strikethrough~`, code, lists and quotes. A click on a link (`http` or `https`) opens it in the system's browser, and pointing at it shows the whole address. An address without `http` is a link too, as in WhatsApp Web, when it ends as sites do (`bare.ts` has the list), so `arquivo.pdf` is not one; it opens with `https`. Somebody's mail opens in the mail program, with only the address: never a subject, a text or a second person. The app asks that address for nothing, and the Rust side checks it again (`crates/bridge/src/links.rs`). In a quote a link is text, because the quote can cut it short.
- **Link previews, locations and polls** (`card.ts`) are drawn from what the message brought ([cards](../../../docs/internals/message-content.md#cards-message-cardsts)): nothing is visited or downloaded, so the image is the small one of the message. A preview has the title, the description and the site that opens, as the browser reads it, whatever the sender calls it. A location has its name, address and small map, and opens Google Maps at its point, which then learns that point, only on a click. One sent in real time is a point of the way, not where the person is now. A poll has its question and options, without votes: "Votos no celular". A message without them, or from an older runtime, shows as before: the text, "Localização" or "Enquete".
- **Media**: photos, stickers, audio, videos and documents ([media](media.md)). Anything else is a line with the kind, the file name and the size, above its caption.
- **Marks**: "Encaminhada" above a forwarded message, and "Editada" before the time of an edited one, with its current text. The text before the edit is not shown.
- **Quotes** show the text of the quoted message, or what it is: "0:04 Áudio", the name of a file or contact, "Foto" with its thumbnail (`quoted.ts`). What is to be seen once has no thumbnail.
- **System events** in a row are one line, "Atualização da conversa". Reactions, which show on their message, and other internal messages have no row.
- **A pinned message** leaves a line of its own: "Dona Marmota fixou uma mensagem.", or "Você…" once WhatsApp accepted it. An unpin leaves none. A runtime that does not say which of the two it was gives the line of a system event.

Message text is untrusted: it is parsed to a tree and drawn as text, never as HTML, and characters that are invisible or reorder text are removed.

## Reading

- It opens at the newest 100 messages, and reads 100 older ones when scrolling gets near the top.
- With `messageId` it goes back up to 20 pages, about 2000 messages. When the message is not reached, or has nothing to show, it says so and stays at the newest.
- It reads again when the bridge says that the account changed: the newest page, more until something known, and the page on screen. There are no timers.
- At the end it follows new messages, and stays there when the window changes size. Elsewhere it keeps the place, and a button goes to the newest ones.
- Each account keeps its open chat, with the messages read and the place, while another account is on screen. It reads nothing meanwhile, and reads again when it is back.
- A proven person's two chats are one conversation in the runtime, which answers for both under either JID, so the history is read once and `linkedPeer` never. While `chat` answers with `joined`, both JIDs in it are the same open chat here. A message keeps the `jid` it is stored under, which quoting and reacting use, and downloading will need. An older runtime sends no `joined`, and each JID is then its own chat.

## The panel

A click on the bar of a chat opens a panel beside it, and the magnifying glass there opens the search inside the chat (`src/panel`). Below 720 px for both, the panel covers the conversation, whose text box then takes no keys. Esc or the X closes it. It only reads, and marks nothing.

- **A contact**: the name, the number to copy, and what the person wrote about themselves, when the runtime saw it.
- **A group**: its description and [who is in it](../../../docs/user/history.md#a-group-group), as WhatsApp says when the panel opens. The runtime asks each time (`group` with `members`), so without a connection the panel says that this is not known. A runtime too old to say who is in it gives only how many.
  - The account comes first, then the administrators, then the others by name, then who has only a number. A name that the person chose starts with "~" and has the number beside it; a saved one, and the verified name of a business, do not. Who has neither a name nor a number that WhatsApp gave is "Contato sem nome": the digits of a LID are never shown as a number. Over ten members, a search finds them by name or number.
  - A click on a member shows who it is: the name, the number to copy, and what they wrote about themselves, when the account knows it. "Conversar" goes to their chat, under the LID or under the number that WhatsApp gave beside it, and is there only when this account has one with a message or a missed call. Without one the panel says so: the app does not start chats.
- **A message of yours in a group**, from "Dados da mensagem" in its menu: "Lida por 2" and "Entregue a 3". These are the people that the account saw receive and read it ([`receipts`](../../../docs/user/output.md)), and the panel says so: nobody knows how many there are, so the ticks never say that everyone read it. The numbers change while the panel is open, if the message is among the newest or near what is on screen.
- **A message of yours to a person**, from the same item: "Lida" and "Entregue", each with its day and time, or a dash. "Reproduzida" is there only for a voice message that was seen to be played. A dash means that the account did not see it, not that it did not happen, and the panel says so.
  - An account that turned its read receipts off (`readReceipts: false` in [`status`](../../../docs/operations/runtime.md)) sees no reads in direct chats, as in WhatsApp Web: "Lida" has a dash, and the ticks of the list and of the messages stay gray. In a group nothing changes, and neither does "Reproduzida": the setting is not about them, says WhatsApp's help. While the runtime does not know the setting, or is too old to say it, the app shows what was observed. It asks again with every change of the account. When the app starts, blue ticks can be there for the moment until the first answer.
- **"Mídia, links e docs"**, from the details of a contact or a group: three tabs, "Mídia", "Documentos" and "Links", each by month and newest first. They ask the runtime for the messages that [have one](../../../docs/user/history.md#reading-messages-messages-search), 60 at a time as the list is scrolled, and go on by themselves over the empty stretches of a long chat (`shared.ts`).
  - Photos and videos are the few pixels that came with the message; the file comes only when it is opened. It opens over the window, as in the conversation, and the arrows go through the photos and videos of the list as far as it was read. "Ver na conversa" goes to the message, by the same way back of 20 pages as the search.
  - A document can be opened, when it is a PDF, and saved, as in the conversation. Its line below, and that of a link, goes to the message.
  - A link is one with `http`, as in WhatsApp Web's list; an address written without it opens only from the conversation. View-once media, stickers and audio are in no tab.
  - The newest page is read again when something of the tab arrives, and the whole list when one of its messages that the conversation has loaded is deleted or edited. The runtime of an account may be older than these lists: the panel then says to update it.
- **The search** asks the runtime's [`search`](../../../docs/user/history.md) for this chat only, under both addresses of a proven person, from two characters on. Accents count. A result goes to its message, by the same way back of 20 pages: an older one is not reached, and the app says so and stays where it is.

What the runtime does not give is not there: photos of people, groups in common, and changing anything.

## Writing

`Composer.tsx` is the text box, and `writing.ts` holds what is written and on its way, apart for each account.

- **Enter** sends and Shift+Enter breaks the line. Holding Enter, pressing it twice, or an Enter that ends an accent never sends twice. Pasting never sends. Opening a chat from the list gives its box the keyboard at once, so what was typed before stays where it was typed. So does coming back to an account whose chat stayed open. A kept draft is continued from its end.
- **Typing after a click on the messages** goes to the box. The click leaves the keyboard with it, because an accent typed as two keys is lost if the box takes the keyboard only at the first one. Until something is written, the arrows, Page Up/Down, Home and End still scroll the messages. Selected text stays selected, and the next letter goes to the box. An open menu, photo, video or document keeps its keys. After Tab to something else, such as the button of a message, or a click on the play button of an audio, a letter still goes to the box, but an accent typed as two keys arrives without its first one: click on the messages or on the box before it.
- **Answers**: "Responder" in the menu of a message. It is offered for text, photos, videos, audio, documents, stickers and contacts, stored where the answer will go. An older runtime quotes only what has text: it refuses the rest, the app says so, and the text stays in the box. Esc or the X cancels it.
- **Drafts** belong to one address of one account and live in memory only: they end with the app. The list shows "Rascunho:" in the chats that were left. When the two addresses of a person separate, the text stays with the one it was written for, and the box says so.
- **Who receives it**: the address the chat was opened with, or the one that stores the message being answered. The bridge adds the account's number, and the runtime refuses if it holds another. Changing the account on screen does not change where a message goes.

| On screen                                    | What is known                                                                                              |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Clock                                        | On its way, or the runtime handed it to WhatsApp without an answer yet                                     |
| Ticks                                        | What the runtime says of the message, as for any other                                                     |
| "Não confirmada"                             | Nobody knows whether it left. It is never sent again, here or by the bridge, and there is no button for it |
| "Não enviada", with the text back in its box | It is proven that nothing left: the runtime refused it, or was never asked                                 |

A message on its way is not part of the history. It goes away when the runtime lists it, found by its ID or by its key in the journal. After a change in the account, an unconfirmed one is looked up by its key (`request`), which only reads.

**Closing the app while sending.** The first request to close is held, with a notice; the second closes. The runtime finishes a request it received also without the app, and the message is in the history the next time. If the request never reached it, nothing was sent and the text is lost. The app never sends anything when it opens. On macOS, Cmd+Q ends an app without asking its window: it is not held, and only gets two seconds for the request to reach the runtime.

## Forwarding

"Encaminhar", in the menu of a message, chooses it and shows a box beside each of the others, as WhatsApp does. A bar in place of the text box counts them; its arrow opens a window to choose up to five chats and optionally write a text. Escape or the cross ends the choice, and the draft is still in the text box. `src/forward` holds it; the bridge asks the runtime for [`forward`](../../../docs/internals/overview.md), which sends the stored content again with a new message ID.

- **Only the account of the message.** The window lists its chats and no others, also in "Todas", where it says which account that is. The recent chats come first; a search goes through all of them, by name or number, also the archived ones. Channels and status posts are not there: nobody writes to them from here.
- **Nothing leaves before the send button**, or Enter in the text. Closing the window forgets what was chosen.
- **Each message to each chat is an action of its own**, with its own key, one after another. The messages go in the order of the conversation, not in that of the clicks, and one deleted meanwhile does not go. The text goes as a normal message, after them and only when all of them were sent.
- **Three ends, as for a text**: forwarded; not forwarded, with the reason; or not confirmed. The last is asked about by its key when the account changes, and never sent again. One that fails does not stop the others, and the notice says how many of them it was. After one that is not confirmed the next still go, so that one can arrive later than they do. A text that did not go is quoted in the notice, so it is not lost.
- **Not offered** for stickers, contacts, polls, places, what can be seen only once, deleted messages, and own ones that did not leave: the runtime would refuse them. They can be chosen beside others, and then the arrow is off and the bar says why. An older runtime does not know the command: the notice says to update it, and nothing was sent.
- A file can take a while, because the runtime may have to bring it and send it up again. "Encaminhando…" stays below the list, and texts do not wait for it. The app waits up to 160 seconds for each chat before it says that it is not confirmed. Closing the app is held once while something waits its turn; closing again leaves the chats not yet asked for without the message, and nothing says so later.

## Photos, videos, audio and documents

"+" beside the text box asks for photos and videos, a document, or audio. Files can also be dropped on the chat, or pasted while it is on screen. `src/sending` does the rest. The system's own dialog gives the page the files, never where they are.

- **Nothing leaves when a file is chosen, dropped or pasted.** The files show first over the chat, with "Enviar para" and its name, a caption for each, and a way to take one out. A caption does not ask for automatic corrections: on macOS, one that waits takes the click that chooses another file. In the list of all accounts, it also says which account they go from. They belong to that chat of that account, and wait there if another is opened. Esc goes back, and asks before it discards them.
- **A photo** is drawn again as a JPEG of at most 1600 pixels on its longer side, turned as it was taken, and never made larger. What the camera wrote in it, such as the place, stays behind, and so does what the system writes in the new one. A transparent background becomes white, and an animated WebP or PNG becomes still.
- **A video** goes as it is, not compressed, with a still image of its beginning. It can carry the place where it was filmed, and the preview says so. Only an MP4 that this system plays goes as a video; others, such as the MOV of an iPhone, go as documents, and the preview says why.
- **An audio** goes as an audio file, never as a voice message, and has no caption. MP3, M4A, AAC, OGG and AMR; others go as documents.
- **Dropped or pasted**, each file goes as what it is, as from "Fotos e vídeos". A folder does not go. What is copied as words and also as a picture of them is pasted as words. On Linux, WebKitGTK gives the page neither a dropped file nor a pasted picture: there, "+" is the way.
- **What goes as a document** goes whole, byte for byte. An image sent that way can carry the place where it was taken, and the preview says so. A GIF and an image that does not open here go as documents, also from "Fotos e vídeos", with the reason and the same warning. A HEIC, the format of an iPhone, opens on macOS and goes as a photo there.
- **One file goes at a time** in each account, in order, and texts do not wait for them. The message being answered goes with the first file; the text in the box stays there.
- At most 100 files at once, of 64 MB each. An empty or larger one is refused before anything leaves.

| On screen                              | What is known                                                                                                                      |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| "Na fila", or how much left, with an X | Nothing was sent, and the X gives it up                                                                                            |
| "Enviando ao WhatsApp…"                | The runtime has the whole file. It can no longer be given up                                                                       |
| "Não enviada", with the reason         | It is proven that nothing left. "Tentar de novo" sends it as a new one, only on that click                                         |
| "Não confirmada"                       | Nobody knows. It is never sent again and has no button. Its key is looked up after each change, and no record there proves nothing |

The files stay in memory only. Those that wait in line end with the app, unsent, and the notice before closing counts only the one on its way.

## Menus

The right button, or the arrow that shows when pointing, opens the menu of a message or of a row of the list. In the list, Shift+F10 or the menu key does too. `src/actions` holds the menu and what it does.

- **A message**: six emoji, then "Dados da mensagem" ([the panel](#the-panel)), for one of yours, "Responder", "Copiar", which copies the selected part when there is one, ["Encaminhar"](#forwarding), "Fixar" or "Desafixar", "Favoritar" or "Desfavoritar", "Editar" and, after a line, "Apagar". The order is that of WhatsApp Web. A voice message also has "Chave do Groq", to change or delete [that key](media.md#voice-messages-in-words). What the runtime would refuse is not offered: a message stored under a number that continues in a LID takes neither a reaction nor an answer.
- **A reaction** shows with a clock until the runtime reports it, and the bubble changes only then. The marked emoji is the account's own; choosing it removes it. A message has one reaction on its way at a time.
- **"Fixar"** pins the message at the top of the chat, for everyone in it, for 24 hours, 7 days or always (`src/pinning`). It has a pin beside its time once the server took it, and the bar at the top shows the pinned messages one at a time, the newest first: a click goes to it and shows the next, and its arrow has "Desafixar" and "Ir para a mensagem". WhatsApp keeps four in a chat. With four, the window says which one goes, the oldest, and "Substituir" unpins it, waits for the server, and only then pins the new one; when the first step is refused or not confirmed, the second is not asked. "Desafixar" takes it out for everyone too, whoever pinned it. Neither has "Desfazer", because the others would see each change. Neither is offered again for a message while nobody knows whether it was done: only the phone can, until the runtime shows it or the app starts again. As in WhatsApp Web, a pin does not move the chat in the list, nor make it unread. An older runtime says nothing of pins.
- **"Favoritar"** records a star for the account, on all its devices; nobody else knows. It is there for the same messages as "Apagar para mim". The star shows beside the time only when the runtime reports that the server has it, and until then the message says "Favoritando…". The bar that counts the [chosen messages](#forwarding) has it too: it stars those without a star, or unstars all when all have one. They go one at a time, and closing the app is held as for "Apagar". "Desfazer", in the word that says it was done, takes it back in those it was done to. Without the star, the message is not starred, or WhatsApp did not say. The starred messages have [a list](../README.md#the-chat-list).
- **"Editar"** is there for a text of the account, or the caption of its photo or video, of the last 15 minutes and not forwarded. `src/editing` opens a window with the message as it is, its quote and photo included, and a box with its text, where mentions have names. Where the way back from the names to the numbers is not sure, the numbers stay. Enter or ✓ saves; the X or Esc leaves without saving. As in a caption, there are no automatic corrections, which on macOS take the click on ✓. The message keeps its old text, with "Editando…", until the runtime reports the new one, with "Editada". It is asked once. When it was refused, the notice says why, and "Editar" opens again with what was written, while the message has the same old text. One that was not confirmed is not offered again; then the old text can be saved too, because others may see the new one. If the message changes on another device with the window open, the window shows it and says so.
- **"Apagar"** asks first, with "Cancelar" under the keyboard. "Apagar para todos" is there only for the account's own messages of the last 2 days, and "Apagar para mim" for any, except one of another person in a group whose author the runtime knows only by number. The bar that counts the [chosen messages](#forwarding) has it too: they go one at a time, from the oldest, and are never tried again. Each stays as it is, with "Apagando…", until the runtime reports it: then it shows "Mensagem apagada", or, when it was only for the account, it is gone, also when another device did it, and a passing word says how many went. There is no undo. Closing the app is held once while any waits its turn; closing again leaves the ones not yet asked for, and nothing says so later.
- **A chat**: archive or unarchive, mark read or unread, copy the number. The mark names the newest incoming message the row showed when the menu opened (`ifLatestIncoming`), so if another arrived the runtime refuses, nothing changes, and the app says so. A chat has one mark on its way at a time.
- **Pinning**: "Fixar conversa" or "Desafixar conversa", for a chat that is not archived. The chat moves when the runtime reports it. A fourth is refused, with a window that says so, and none is unpinned to make room. After an unpin, "Desfazer" pins it again for 6 seconds: it is a new pin, so the chat goes to the top. Archiving a pinned chat unpins it, which the runtime does.
- **Muting**: "Silenciar notificações" or "Reativar som das notificações", only for [this app's notifications](notifications.md#muting-a-chat).
- **What became of it** shows below the list: a passing word when it was done, and a notice that stays until it is closed when it was refused or not confirmed, also if something else is done meanwhile. Nothing is tried again.

## Speed and memory

Only 120 to 300 rows are in the document; `window.ts` chooses them and `Scroller.tsx` keeps the place while rows come and go, since WebKit has no scroll anchoring. All the messages read stay in memory until another chat is opened in that account. Contact names and the keys of recorded sends stay for each account.

## Limits

- Only the six emoji of the menu can be sent. The menu of a message needs the mouse.
- WhatsApp keeps drafts when it is closed; this app does not.
- An edit cannot mention someone new, and what was written in its window is lost on Esc, as in WhatsApp.
- A refused or unconfirmed message of another chat shows when that chat is opened. The list shows only the refused one, as "Não enviada:".
- A group where only administrators write is not known before sending.
- An older runtime does not say that a message was forwarded, and says that it was edited only when it does not have the original.
- The runtime tells only the text and the kind of a quoted message. The length of an audio, the name of a file or contact and the thumbnail of a photo show only while the quoted message itself is loaded.
- The content of events is not there: the runtime does not give it. Nor are the votes of a poll.
- "Hoje" and "Ontem" change with the next message or change, not at midnight.
- Messages that a history sync adds in the middle of what is already loaded, neither among the newest nor near what is on screen, show only when the chat is opened again.
- WebKit keeps the memory of a closed chat for the next one instead of returning it to the system.

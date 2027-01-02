# Photos, stickers, audio, videos and documents

`src/media` shows them inside a message. The pictures of people and groups are [apart](#profile-pictures). Playing an audio or a video, or opening a photo marks nothing and tells nobody: the app does not say who listened to what.

## What it does

- **Photos** take their place from the size the sender declared, before the file comes, so nothing moves while reading. Meanwhile the tiny preview that came with the message is there, blurred. A click [opens the photo over the window](#an-open-photo); the arrows go through the photos and videos of the messages already loaded, and Esc closes it. It can be [enlarged](#an-enlarged-photo). It is the same from [the list of what was sent](conversation.md#the-panel).
- **Stickers** have no bubble and do not open. A click on one that has [a sound](conversation.md#stickers-with-a-sound) plays it. Animated stickers of the newer kind (`lottieStickerMessage`) stay a line of words: the runtime cannot download them. The [panel of stickers](conversation.md#stickers) keeps its own files, also in memory only: those on screen, and up to 8 MB for the next time that it opens, until the connection of the account goes. The last ones sent stay for their messages, which so show them at once.
- **Audio**: one line, which the owner chose in a mockup on 2026-12-29 and whose text here was not reviewed yet: play, its drawing, the time, the [words](#voice-messages-in-words) of a voice message, and the hour with the ticks. In a narrow window the hour goes under it. While it plays, the speed (1×, 1.5× or 2×), which begins at the one in [the settings](settings.md), is under the time, and both are its button, so nothing in the line moves aside. A click on the drawing, or a drag, plays from there. An audio that is not a voice message has the same line, with its own icon in place of the words. One plays at a time, and it [goes on out of its conversation](#an-audio-out-of-its-conversation). Each one goes on from where it was left, also after another audio, until the app closes (owner, 2026-12-30: it is what WhatsApp Web does); one heard to its end begins again. Recording, or a video, pauses it, and it does not go on by itself. The bubble is as wide whatever else is in the message.
- **The drawing of an audio** is one shape, as thick as the audio is loud (`src/media/shape.ts`): the 64 levels that came with the message, against the loudest of them. What is low is drawn lower than it is, so a pause is seen among words. Without them, as in a song, it is the same all along, because nobody knows what is in it. What was played is lighter, up to the exact point. It grows a little where it plays and under the mouse (`src/media/wave.ts`), as much as the [pace](motion.md) says. It draws itself frame by frame only then and only on screen: an audio that stands still costs nothing.
- **Not heard**: a received voice message that was not listened to has the color of the account on its play button and its wave, and its name for a screen reader says it. The runtime tells it in the message's `heard`. Without that field, as from an older runtime, nobody knows, so it looks as any other. One that plays here is heard at once, in the memory of the app only: neither the runtime nor the sender is told. `src/media/heard.ts` is the only place that decides it.
- **A voice message in words**: "Transcrever", in the line of the audio, sends it to Groq, and the words stay under it. See [below](#voice-messages-in-words).
- **Videos** are a still with a play button, how long they are and how large. A click [opens the video over the window](#an-open-video), where it comes whole and plays at once, with the controls of the app (asked for by the owner on 2027-01-02, who has not reviewed this text yet; before, it played in its message with the controls of the system). The message never changes its size, also when the video does not say its own. A GIF stays in its place: it waits for a click, is silent and repeats, a click pauses it, and it stops when it is more than a screen away. After a click on the play button of an audio, the space bar plays and pauses it. One video or audio plays at a time, GIFs aside.
- **Documents** are [a card](#the-card-of-a-file). A click opens a PDF, or [a text or a CSV](#an-open-text), over the window, and [downloads](#a-saved-file) anything else. A photo and a video that are documents open there too. The arrow at its end always downloads. Neither happens by itself, and the app never opens a saved file.
- **View-once messages** say "Visualização única · abra no celular" (owner, 2026-12-30), after the icon of what they are, and their file is never asked for. One whose content did not come, which the runtime marks with `viewOnce`, says the same without an icon; any other without content still says "Aguardando esta mensagem". Their caption belongs on the phone, so the app does not show it; only an answer to one that is not loaded here still brings it in its quote, because the runtime does not say there that it was to be seen once. The list of chats, the look at a chat and the notifications say the same.

Photos, stickers with their sounds, and voice messages come by themselves when they are on screen or less than a screen away. An audio file, which can be large, waits for a click. What leaves the screen before it came is cancelled, except a GIF, which the person asked for: that one goes on until a few hundred messages away. A video that is closed before it came is cancelled too. Videos and documents show how much of them is here with [a line](#what-is-on-its-way), can be cancelled, and come one at a time, so photos never wait for them.

## An audio out of its conversation

Chosen by the owner in a sample on 2026-12-30, after WhatsApp Web; the owner has not reviewed this text yet. An audio plays on when another chat, another account, the settings or the page of the agents opens. While its message is not on screen, also because the person scrolled away from it, its line is elsewhere (`src/media/NowPlaying.tsx`):

- **At the foot of the list**, below the chats that are away, with the [toasts](toasts.md) over it. A chat without a list beside it has it under its header, because the text box is at the foot. The settings and the page of the agents have it at their foot. So there is a button to pause it wherever the person is, but for the panel of a chat in a narrow window, which covers the message and the line.
- **It has** play, who speaks and in which group, the drawing to go to another place, the time, the speed, and an X. The name goes to the message. An audio of an account that is not the one on screen has its sign on the picture. The keyboard stays where the person writes.
- **It goes** when the message is on screen again, with the X, which keeps the place, and at the end.
- **It waits, paused,** when something else is recorded or played: a voice message, a video, the sound of a sticker. It never goes on by itself. Another audio takes its place.
- **The voice message after it** plays by itself, as in the chat, also one that came meanwhile: the messages of that chat are read on while the audio is in the player (`src/media/following.ts`), and nothing is marked as read.
- **It stops** when its message is deleted, and when its account is turned off or removed. Without a connection it plays to its end, because the whole file is here. The next one then waits, paused, and says why; when the connection is back it takes a click.
- **Its file** is the only one of a chat that stays after it, until the audio is let go (`Files.close`).

## An open photo

A photo, a video, a PDF or [a text](#an-open-text) opens over all of the app, which waits behind it out of focus. The owner chose this look in samples on 2026-12-30, with as little around it as possible, and has not reviewed this text yet. `src/viewer` has it: `Frame.tsx` is what is around each kind, over the [same window](plan.md#a-new-window) as the others, and `Viewer.tsx` a photo or a video.

- **At the top**: who sent it and when, in the middle, away from the buttons of macOS. A file has its name there. Then three icons: "Ver na conversa", which goes to the message, "Baixar" and "Fechar". The words of the message are below the photo.
- **Behind it** is the app, blurred, in the theme of the app. In the light theme it is a little darker than the app, so that the photo stands out. Behind a file it is almost all covered, so that nothing is in the way of reading.
- **The others** are in a row at the foot: the photos and videos that are loaded in this chat, or in the list that it was opened from, from the few pixels that came with them, so nothing is brought for it. A click goes to one, as the arrows beside the photo and those of the keyboard do. A window that is too low has no such row.
- **Two clicks on what opens it** open it once: the second one, which falls on what is open, neither closes it nor pauses a video (asked for by the owner on 2027-01-02, who has not reviewed this text yet).
- **While the mouse rests**, for some two seconds, all of that goes but the photo and its words. It comes back when the mouse moves, or with Tab. Over a video it goes only while it plays.
- **A photo that was sent as a document**, a JPEG, PNG, WebP or GIF, opens there too, among the others and with its name. Its first bytes decide, not its name: a HEIC or a file that only says that it is a photo does not open, and says so.
- **Until the file is here**, its few pixels stand blurred where the photo will be, in the size that the sender declared, and the photo then shows over them. Without a declared size, they take the room there is. A photo that the conversation already has is there at once.
- **"Baixar"** is the same as [for a document](#a-saved-file). A photo and a video have no name, so the app gives them one with when they were sent, such as `Foto 2026-12-29 16.34.12.jpg`. The file is brought again, whole, straight to its place. A [toast](#a-saved-file) says how it ended, over the photo. Closing the photo does not stop it.
- **What can be seen only once** never opens here and is never saved: `inPlace` and `Saves` refuse it, and so does the runtime.

A file that [waits to be sent](conversation.md#what-waits-seen-before-it-leaves) opens in the same viewer, where a PDF and a text are among the others.

All of `src/viewer` is in a file of its own, which the app brings just after it draws the first chat (`ready.ts`): the app starts with less, and a click still opens at once.

## An open video

Its look is that of the sample that the owner approved on 2026-12-30; the owner has not reviewed this text yet. `src/viewer/Film.tsx` has it. A video of the conversation, of the list of what was sent and one sent as a document all open here.

- **The bar** below it, where a photo has its zoom: play or pause, where it is, a line to go elsewhere, how long it is, the sound on or off, and the full screen. No speed and no volume, which are of the system.
- **A click starts it**: the one that opens it, or one on it in the row of the others. The arrows only go to it, and nothing is brought until it is started. It fills the room there is, in the shape that its own file says.
- **It goes on from where it was left**, until the app closes, as an audio does. One that ended begins again. It goes there once it can play, and only then starts: sent there while it starts, WebKitGTK says that it plays and stays still.
- **The space bar** plays and pauses it, also after a click on another button of the bar; a button that Tab went to does what it says. A click on the video does the same as the space bar.
- **The arrows** go to the other photos and videos. When the line or the video has the keyboard, which a click gives them, they go 5 seconds back and forward.
- **The full screen** has the video and the bar, which goes with the pointer while the mouse rests. There the video has the keyboard. Esc leaves it, and the next Esc closes the video.
- **A GIF** has no bar: it is silent, repeats, and a click or the space bar pauses it.
- **A video that was sent as a document**, an MP4, a WebM or a MOV, opens there too, among the others and with its name. Its first bytes decide, not its name: one that only says that it is a video does not open, and says so.
- **What the system cannot play** says "O vídeo não abriu.", with "Tentar de novo" and "Baixar".

## An open PDF

The app draws it, with [PDF.js](https://mozilla.github.io/pdf.js/) and as the sample that the owner approved on 2026-12-30; the owner has not reviewed this text yet. Before, the viewer of the system did, in a frame. `Book`, in `src/viewer/Reading.tsx`, opens it, and `src/viewer/pdf` has the rest.

- **The pages** are over the blurred app, one below the other, as large as their paper, or as the window when it is narrower. What is around them stays while the mouse rests, because this is reading. A click beside a page closes nothing.
- **The bar** at the foot has the small pages, which page of how many is being read, smaller, how large, larger, turn, and [the search](#the-words-of-a-pdf). Turning is of all the pages, and only while the PDF is open.
- **How large** it is, is said of the paper: 100% is its own size. A click on that goes to the width of the window, and from there to a whole page. The wheel, a pinch and the keys are [those of a photo](#an-enlarged-photo): around the pointer, or the middle, and ⌘0 goes back to the size it opened with. It goes from 25% to 500%, or further when what fits is further.
- **The small pages** are in a column beside it, with the one being read marked and always in sight. A click goes to one.
  - They are there from the start in a window wider than 760 px, and the button closes them (asked for by the owner on 2026-12-31, who left the width to the app and has not reviewed this text yet). It is the width from which the app shows the list and a chat side by side. Just over it a page of A4 is at 75%, and words of 12 points are 12 px high; in the 960 px that the app opens with, it is at 100%.
  - What the person chooses with the button wins over the width, until that PDF closes. Without a choice they come and go with the width of the window. The next PDF begins again, and nothing is kept.
  - A PDF of one page opens without them, because there is nowhere to go. This was the choice of an agent, not of the owner.
  - The first page is drawn before any of them. Until the PDF is open its blank paper already leaves them their room, unless the message says that it has one page. A file that waits to be sent does not say it, so one of a single page goes to the middle as it opens.
- **The keyboard** is of the pages from the start, and again after a click on a button: the arrows, Page Up and Page Down, the space bar, Home and End. The app itself [takes the pages there](motion.md), because the animation of the web view loses a key that comes during it (`keys.ts`). Esc closes.
- **One with a password**, or that is not a good PDF, says so, with "Baixar" beside it. The app does not ask for the password.
- **What cannot be drawn is said**: "Parte deste PDF não aparece aqui." It shows when PDF.js leaves out an image, the words of a font or the rest of a page, which it only writes to the console (`worker.ts`), so that nobody takes a page with nothing for a page that has nothing.
- **Its words** can be [selected, copied and looked for](#the-words-of-a-pdf).
- **Nothing in it is a link or a form to fill in.** What was filled in is drawn.

Only what is near is drawn: the pages within half a screen, and the small ones within half of their column. A page that leaves gives its canvas back at once, one that only passes is not drawn, and what is being drawn for a size or a place that changed stops. A canvas has at most 16.8 million pixels (64 MB), also with a large zoom on a sharp screen: beyond that the page is a little softer. An image of more than 268 million pixels is left out, and said to be. Closing the PDF takes its fonts out of the page and ends its worker, and so all that it had. A worker that is too busy to answer is ended after two seconds, and the fonts then stay in memory until the app ends.

### The words of a PDF

The owner approved the search and the selection on 2026-12-30, the button in the same sample, and has reviewed neither this text nor the look of the search yet.

- **To select**, the mouse goes over the words as over any text, also in a larger page, in a turned one and from one page to the next. The arrow becomes that of a text there. ⌘C (Ctrl+C on Linux) copies in the order that the PDF gives, with a line where the page has one, and without the invisible characters that hide or reorder text. The keys that scroll and enlarge leave the selection as it is, and turning the pages ends it. Among [the files that wait](conversation.md#what-waits-seen-before-it-leaves), the arrows Left and Right go to no other file while something is selected, or while the search has the keyboard.
- **⌘A selects the page being read**, not the document: only what is near the screen has its words, and a part must not look like the whole.
- **To look for something**, the magnifier of the bar or ⌘F opens a small box over the bar. It says "3 de 12"; Enter and its arrows go to the next one and the one before, with Shift, and around the ends. Every place is marked, the one that the person is at in orange. Esc closes the search, and the next one the PDF.
- **What is the same** (`words.ts`): the case, the accents, the shape of quotes and dashes and how many spaces there are do not count, as in the readers of PDF of the browsers. A phrase is found through the pieces and the lines that the PDF breaks it in, and a word through the hyphen at the end of a line, written with it or without. A phrase that goes from one page to the next is not found.
- **A long document** (`search.ts`) is read a page at a time, from the one on screen to the last and then from the first. The first place shows at once, and "3 de 12…" says that it still reads. It works for 8 ms at most before the screen can draw, and stops when something else is written or the search closes. After 10,000 places it stops too, and says "de 10.000+".
- **One without words**, as a scanned one, says "Este PDF não tem texto para buscar." The app does not read words in pictures.

`Words.tsx` puts the words over each page that is near the screen, and over the ones where a selection begins and ends, which would be lost with them. PDF.js makes them: one element for each piece, with its text and its place, and no color. They are laid out once, in points of the paper, and then only enlarged, so another size leaves what is selected. What is found is painted with the highlights of CSS, which add no element. `selection.ts` takes the mouse to the nearest piece of the same line where there are no words, which WebKit takes for the end of the page. The search keeps at most 4 million letters, about 32 MB, and reads what is past them again. Of one page it takes 30,000 pieces, some ten times a full one. Closing the PDF lets go of all.

### What a PDF can do

Anybody can have sent it, so nothing of it is trusted.

- PDF.js draws it in a canvas. Of the rest only its words come to the page, as the text of elements that the app and PDF.js make: never as HTML, with nothing to click. Their place is set from the script, which the policy of the page allows, and that policy did not change. What is looked for or copied goes to no log and no file. The part of PDF.js that runs scripts is not in the app. Those for links, forms and attached files are never called, and XFA is off. This version uses no `eval`, so there is none to turn off.
- The bytes come from the Rust side, as those of any file, and the page gives them to PDF.js. It never has an address.
- It is read in a worker. **A worker of WebKit does not take the policy of the page**: seen on Linux, one could ask the network for anything. So the Rust side gives every script a policy of its own (`WORKER_POLICY` in `src-tauri/src/main.rs`), which allows only the app's own scripts and WASM. Seen in the built app: the same request leaves without that policy, and does not with it.
- The window goes to no address but its own, and has no frame. The policy of the page lost what only the viewer of the system needed: `frame-src blob:`, and two inline styles.

### What it costs

| File of the build | When it comes                  | Size     |
| ----------------- | ------------------------------ | -------- |
| `Pages`           | With the first PDF that opens  | 520 KB   |
| `worker`          | With each PDF that opens       | 1,250 KB |
| `kept`            | When a PDF asks for what is in | 495 KB   |

`kept` has the decoders of scanned pages, JBIG2 (138 KB) and JPEG 2000 (294 KB), and two fonts of signs, as the ticks of a form (62 KB). They are text because the policy lets the page fetch nothing. The app starts with none of these. `scripts/bundle-size.mjs` has a limit for each.

Left out, on purpose:

- **The tables of old Asian fonts** (CMaps), 1.17 MB, or 1.56 MB as text. Only a PDF that names one without bringing its font needs them, mostly in Chinese, Japanese and Korean. Its words do not appear, and the app says so.
- **The fonts that PDF.js has for common names**, such as Helvetica and Times, 0.75 MB. The system's own take their place, so a line can look a little different.
- **Color profiles.** The colors of a PDF made for a press are near, not exact.

PDF.js 6.5.438 is under the Apache License 2.0. Its license and those of what is inside it go with the app, in `assets/pdfjs.LICENSE.txt`, which `vite.config.ts` makes. That is inside the executable, so `pnpm app:bundle` also puts it where a person can read it: `PDFJS_LICENSE.txt`, in `Contents/Resources/runtime`, beside that of Node.js. It is the build for older browsers, because the app runs on macOS 15. For another version, look again at what it asks for: `worker.ts` knows its words.

On macOS, `scripts/pdf-macos.ts` opens an invented PDF in a web view, with the worker of the build and both policies, and looks at what is drawn, copied and found. CI runs it after a merge. Not seen on a Mac yet: a pinch, a drag over the words with a real mouse, and how it looks.

## An open text

The owner decided on 2026-12-30 that a text and a CSV open, a CSV as a simple table, and has not reviewed its look or this text yet. `src/viewer/Plain.tsx` has it, around it is the same as around a PDF, and nothing goes while the mouse rests.

- **What opens** is said by how the name ends: `.txt` and `.md` as a text, `.csv` and `.tsv` as a table. Only a name without an end leaves it to the declared type. HTML, SVG, XML and code only download, and so do the files of Word and Excel.
- **A text** is as it was written, in letters of one width, with its long lines folded. Markdown is not drawn, and an address is not a link.
- **A CSV** is a table, whose first row stays at the top. `table.ts` finds what separates its columns: a tab, `;` or `,`, the one that gives the most rows with as many cells as each other. Quotes hold separators, lines and other quotes. When no more than half of the rows agree, or quotes never close, it opens as a text. It is only to read: nothing sorts, filters or edits it.
- **The keys** that scroll are [those of a PDF](#an-open-pdf), wherever the keyboard is, and a click beside the text closes nothing. The text can be selected and copied.
- **Its letters** (`decode.ts`) are UTF-8, or UTF-16 when it begins by saying so. What is not UTF-8 is read as Windows-1252, which the Excel of Brazil still writes.
- **Of a large one, only the beginning is drawn**: 500 kB of a text, cut at the end of a line, and 20,000 cells of a table within the same 500 kB. A line at the foot says so, with "Baixar" beside it. Each takes about a quarter of a second to lay out on Linux, during which the app waits; the whole file is in memory, as any other.
- An empty file and one that is not a text say so, with "Baixar".

## An enlarged photo

Asked for by the owner on 2026-12-29, and its buttons on 2026-12-30; the owner has not reviewed this text yet. `src/viewer/enlarge.ts` does it, only for an open photo: a video and a photo in the conversation stay as they are, and [a PDF](#an-open-pdf) shares its wheel, pinch and keys.

- **The buttons** below the photo make it smaller and larger, around the middle, and between them is how large it is. A click on that goes back to the size that fits, which is 100%.
- **⌘ and the wheel** (Ctrl on Linux; a Mac takes both, because there Ctrl can be of the system's own zoom), or **a pinch** on the trackpad of a Mac, enlarge around the pointer. **Two clicks** take it to 2.5 times around that point, and back. **⌘+, ⌘− and ⌘0** go around the middle.
- It goes from the size that fits to five times that, or to all the pixels of the file when they are more. It is drawn from the whole file that is already here, never from the small preview.
- Enlarged, a drag, the wheel or two fingers move it. Its edges stop at the room between the buttons, so nothing of it can only be seen behind them; who sent it, its words and the row of the others give their place meanwhile.
- **Esc** goes back to the size that fits, and the next one closes. Another photo starts at the size that fits. A closed one goes back to the conversation from the size it had. A drag is not a click, so it closes nothing.
- The keys are heard on the window before anything else, with `preventDefault`, so another zoom only has to leave what was already taken.
- **Each two clicks in a row count** (asked for by the owner on 2027-01-02, who has not reviewed this text): also the third and the fourth, which WebKit sends with no `dblclick`, the first on the blurred preview and the second on the photo, and with a hand that shakes a little. Only the click that opened the photo is not one of the two.
- **Nothing of a photo or a video is selected but its words** (the same request). On a Mac, WebKit looks for letters in a photo that the mouse is over (Live Text), and once it found some, two clicks selected all of the photo. So the viewer cannot be selected, except its caption, and a drag that begins out of the caption does not select that either. The letters inside a photo cannot be selected there for the same reason. A file that is read keeps its selection.
- **On Linux a pinch is not of the photo.** WebKitGTK sends the page no event of it, and enlarges the whole window by itself, as it did before. The wheel, the two clicks and the keys work there.

## The card of a file

`Card.tsx` draws it, in the conversation, in the list of what was sent, and while a file is sent (`src/sending/Shipment.tsx`), so nothing moves when it arrives.

- **A small page** at the start: its first page, when the message brought a thumbnail, or a drawn one with a band in the color of its type. Both have the same size. The kinds are PDF, text, sheet, slides, archive, image and other (`paperOf` in `look.ts`).
- **The name**, in up to two lines, and whole under the mouse. The band says how the name ends, because a saved file opens as that, not as the type that the sender declared. The name leaves its end out only when the app knows it, the declared type agrees, and what is left does not end as another file: `conta.pdf.exe` stays whole. A PDF with its first page has no band; anything else with a thumbnail keeps it, because a picture proves nothing about a file.
- **Pages and size**, and nothing else.
- **A click on it** opens a PDF, [a photo](#an-open-photo), [a video](#an-open-video) or [a text](#an-open-text), and downloads the rest.
- **At its end**, the arrow, and in its place an X that cancels while the file comes or goes, with [the line](#what-is-on-its-way). A tick stays for two seconds.
- **Two buttons**, side by side, never one inside the other: the card and the arrow. Their names have the whole name of the file. When both save, Tab stops only at the arrow.

## What is on its way

One look for what is sent and what comes: a thin line, which the owner chose in a sample on 2027-01-02; the owner has not reviewed this text yet. `Line.tsx` and `line.css` have it.

- **In a bubble**, it is along the lower edge, cut by the corners: a voice message, an audio and a card. In the list of what was sent it is along the row, and in the viewer, for "Baixar", under the button.
- **Over a photo, a video, a GIF or the blank paper of what is read**, it is inside, near the lower edge, and the X is in the upper right corner. It is white on a dark bed, so it is seen over any photo. Where the hour is over the photo, the line ends before it, on the same height.
- **It fills** with the bytes. With a light that runs along it, nobody knows how much is left: before the first bytes of what comes (only the bed), while a file is written, and until WhatsApp answers for one that is sent (the whole line).
- **No words on screen** for that. How much of it, "Na fila" and "Enviando ao WhatsApp" are under the mouse, and the line is a `progressbar` with them. What is not progress is still said: "Aguardando a conexão da conta", and why something failed.

## When a file does not come

| It says                                              | And offers             |
| ---------------------------------------------------- | ---------------------- |
| Não foi possível baixar.                             | Tentar de novo         |
| Não está mais no servidor.                           | Pedir ao celular       |
| O celular não respondeu a tempo. …ainda pode chegar. | Tentar de novo         |
| Não está mais disponível.                            |                        |
| Este formato não abre aqui.                          |                        |
| Não é um arquivo de texto.                           | Baixar                 |
| O arquivo está vazio.                                | Baixar                 |
| O vídeo não abriu.                                   | Tentar de novo, Baixar |
| O PDF não abriu. Este PDF pede uma senha.            | Baixar                 |
| Não abriu aqui. Veja no celular.                     |                        |
| Para ver aqui, esta conta precisa ser atualizada.    | Tentar de novo         |

A [download](#a-saved-file) says the same in a toast, and two things more: “Não foi possível gravar nesse lugar.”, with “Tentar de novo”, and “Sem acesso à pasta.”, with “Mudar pasta”.

Only that click asks the phone, which can take up to a minute. When the runtime is already streaming all it can, the bridge asks again by itself. The last one is a runtime from before [media over the socket](../../../docs/internals/overview.md#media-over-the-socket); the rest of the app works with it.

“Este formato não abre aqui” is for a type that the app does not know. When the type is known and the player refuses the file, a video is tried twice more by itself, with the bytes that are already here: WebKitGTK refuses some good videos of a few MB, and often takes them the next time. On a busy computer it can also refuse one without an error, and only say after some seconds that nothing more comes (`stalled`): that counts as the same. “Tentar de novo” does the same again. On a Linux without a decoder of H.264 (`gstreamer1.0-libav` on Debian and Ubuntu) no video of WhatsApp plays, and each one ends there: “Baixar” still works.

## Where the bytes go

The runtime streams the file, the bridge holds it until its last line says that it is whole, and the page keeps it as a `blob:` address, but for a PDF and a text, which have none. It is never written to disk by the app, on either machine, unless the person asks for it with "Baixar".

The type comes from the file's own first bytes, in `crates/bridge/src/media.rs`: JPEG, PNG, WebP and GIF as images; Ogg, MP4, MP3 and AAC as audio; MP4, WebM and MOV as video; PDF. What the sender said about the type is not used, so nothing else, such as SVG or HTML, reaches the page as something it could draw or run.

A text has no first bytes of its own, so for one the bridge looks at all of it: it is refused with a NUL or another control character that no text has, the ones that browsers also take for a binary file, or as a UTF-16 that is not whole. It is always called `text/plain`, whatever it holds, and the page only ever writes it as letters. HTML named `.txt` shows its source.

Each account brings two files at once, apart from its reads. It keeps up to 32 MB that are not on screen, and lets go of them when another chat opens or the account disconnects.

### A saved file

Asked for by the owner on 2026-12-30, who approved it in a sample and has not reviewed this text yet. Before, every file asked for its place.

1. The arrow, the card of what does not open here, and "Baixar" in [the menu](conversation.md#menus) of a photo, video, audio or document do the same. The file goes to the folder of the downloads, without a question: that of the system, or the one chosen in [the settings](settings.md#where-the-downloads-go). Its name is the declared one less any folder and invisible characters, or [one for a photo or a video](#an-open-photo). A name that is taken gets a number, as `nota (2).pdf`: nothing there is ever replaced. With Option (Alt on Linux) on the click, which makes the menu say "Salvar como…", or when the settings say so, the system's dialog asks for the place. The page never learns the path.
2. The file comes into memory, with its progress. Leaving the chat does not stop it.
3. Once proven whole, it is written beside its place, readable only by this user, and then takes its place. In the folder of the downloads, an empty file holds the name for that moment. A failure leaves what was there, and closing the app waits for the end of this step. On macOS it has the mark of a download, so the system checks it before it runs.

macOS seems to ask once whether the app may use the folder, with the words of `src-tauri/Info.plist`: a test program that writes in the same way waited about two seconds the first time, and no more until its permission was reset. Nobody saw the question itself, and neither a refusal nor a folder in Documents was tried.

When the folder is gone, as with a disk that was taken out, nothing is brought. When macOS does not let the app in, that is known only as it is written. In both, nothing is written elsewhere: a toast says so, and "Mudar pasta" goes on with another.

A [toast](toasts.md) says how it ended (`src/media/downloads.ts`): "Foto baixada", with "Mostrar", or why it did not come, with what can be done. "Mostrar" shows the file in the Finder, and on Linux its folder: the app itself never opens it. The Rust side keeps where the last 500 went, until the app ends, and the page only has their tickets. After a second on its way, a toast also has "Cancelar".

The dialog is [`rfd`](https://github.com/PolyMeilex/rfd), used only by `src-tauri`.

### Several files

"Baixar (5)", while [messages are being chosen](conversation.md#choosing-messages), downloads the photos, videos, audios and documents among them, and counts only those. Asked for by the owner on 2026-12-30, who approved it in a sample and has not reviewed this text yet.

- **"Baixar as 5"**, below "Baixar" in the menu, takes the photos, videos and documents that came together, without choosing them. They are of the same person, at most 10 minutes from one to the next. That person's texts and audios between do not part them, and a message of another person does. Only the messages that are loaded count (`src/media/together.ts`).
- **They come one at a time**, the oldest first, each by the steps above, loose in the folder. Leaving the chat stops nothing. One that is already on its way is left out.
- **One toast for all**: after a second, "Baixando 2 de 5…" with "Cancelar", which keeps those that are saved. Then "5 arquivos baixados", whose "Mostrar" shows them all.
- **Some that fail** do not stop the others: "2 de 5 falharam", and "Tentar de novo" asks only for those. When all of them are only on the phone, it says "2 de 5 expiraram" and offers "Pedir ao celular". No other button asks the phone.
- **Without a place to write** it stops at the first one, says why, and goes on with the rest once there is another.
- **With Option on the click**, or when the settings ask for the place, the system asks once, for the folder of all of them, and a new try goes there too. It is only for these files (`place_for_several`): the page has a ticket for it, and never the path.
- **Closing the app** while some wait for their turn is held once, and no account is turned off or removed meanwhile.

## The memory of a sticker that moves

A web view decodes the pictures of an animated image ahead, 1 MB for each one of 512 by 512. When the last element that shows it leaves the page **out of sight**, WebKit keeps them: 6 to 9 MB for a sticker that goes by, and up to 24 MB for one that was seen for a second. A conversation does exactly that, because it takes out what is more than a screen away. In a test on Linux the page only grew, to 2.7 GB after 160 stickers, and gave nothing back in 5 minutes, 4 of them with the window hidden. A sticker that stays on screen, one that does not move, a photo, and the panel of stickers do not grow. The sound has nothing to do with it.

So as the picture of a sticker leaves (`letGo` in `src/media/Media.tsx`), a copy of one pixel is at the top left corner for 200 ms: in sight for WebKit, and too small and short to be noticed. Its height is fixed too, because who sends a sticker chooses its shape.

The page in MB, private memory on Linux and the footprint on macOS, which are not counted alike. Two runs on macOS, a virtual one:

|                                                 | Linux, before | Linux, now | macOS, before | macOS, now |
| ----------------------------------------------- | ------------- | ---------- | ------------- | ---------- |
| A chat with stickers, up and down 12 times      | 361           | 220        | 214, 207      | 168, 160   |
| 64 different stickers that move, each seen once | 616           | 231        | 300, 290      | 183, 205   |

The frames are the same with it, as near as these machines can tell.

What was tried and does not go in:

- **`decoding="sync"` on the stickers** holds the memory, but each picture is then decoded where the page is drawn. On macOS, with three moving while the conversation rolls, the frames fell from 59 to 29 a second. A sticker also ran more than 2 seconds ahead of its sound. On the photos it changes nothing.
- **To empty the `src`, hide the picture or change its `decoding`** once it is out of sight: it is too late.
- **A copy that is fully transparent**: WebKit does not count it as in sight.
- **To give a sticker that comes back the same address**: it helps only with those that repeat, and keeps their files.

Not known: where in WebKit it happens. Seen in WebKitGTK 2.52.6 and on macOS 15, with invented stickers. If a new version gives the memory back by itself, `letGo` can go.

## Profile pictures

`src/list/pictures.ts` keeps them, and `Avatar` draws them wherever a person or a group is: the list, the header, the panel, the members, who reacted, the windows, and [beside the messages of a group](conversation.md#what-it-shows). The initials are there at once. The picture is drawn over them, in the same place, so nothing moves. `src/AccountPicture.tsx` does the same with an account's own picture [over the list](../README.md#the-accounts), under its count, in the settings, under its state, and where an account that shows no chats has the screen to itself. The small sign beside a chat and in the windows keeps the letters: two accounts can have the same picture.

- **Only those on screen are asked for**, once they stay there for a moment, up to 50 in one [`profile-pictures`](../../../docs/internals/overview.md#profile-pictures). The runtime answers at once with what it has, and asks WhatsApp slowly for the others: while it does, the app asks again every 2 seconds.
- **A change** shows within 5 minutes on screen. Nobody tells the app of it, so it asks the runtime again, which has its own copy and knows. Nothing is asked while the window is hidden.
- **Each account has its own**: the same person can show a picture to one and not to another.
- **In memory only**, up to 8 MB for all accounts, without what is drawn. When an account disconnects, those of it that are not drawn leave. So the row over the list keeps the last picture of a disconnected account until the app ends.
- **What reaches the page** is a JPEG by its first bytes, as a `blob:` address. Anything else leaves the initials.
- **An older runtime** refuses the request: the initials stay, and it is not asked again until it reconnects. One that knows pictures but not the account's own says `not-observed` for it: that one too waits until the account reconnects.

It is the small picture of WhatsApp, about 96 pixels, so it is a little soft in the panel.

## Voice messages without the noise

`src/recording/connect.ts` puts the filter between the microphone and what hands the sound to the encoder; `src/recording/denoise.ts` has the filter and is a file of its own in the build, which the window loads only when the setting is on.

- **The start is not lost.** The filter loads while the microphone opens. What is said before it is ready waits in `hold` of `src/recording/tap.js` and goes through it after, so the recording stays that much behind the voice until its end. The package does not say when its WASM is ready, and gives silence until then: a low tone goes through it first.
- **The end is not lost.** The filter holds back 32 ms, so the recording ends after they, and what still waited, came out. The microphone is free at once.
- **Without the filter, the voice is recorded as it is**, from its first sample: when it does not load in two seconds, or stops in the middle.
- **The volume comes after it**, so what it takes out is not made louder.
- **What it costs**: 273 KB in the build and, on the Linux it was measured on, 6% of one core while it records. It keeps what is under 8 kHz.

To see on a Mac, where it was never measured:

1. With the setting on, record, and look at the console of a development build: `Refused to create a WebAssembly object` means that the policy stopped it, and the voice was recorded with its noise.
2. Play the same noise near the microphone, such as a fan, and record the same sentence with the setting off and on. In each file, `ffmpeg -ss 0 -t 1 -i FILE -af volumedetect -f null -` says how loud a second without voice is.
3. macOS filters the microphone too when "Uso caixas de som" is on, so do this with it off.

## Voice messages in words

"Transcrever", an icon in the line of each voice message, asks [Groq](https://groq.com), a service in the United States, for its words. Nothing is transcribed without that click, and it does not mark the message as listened. The words can be wrong, and the name of the button says so when pointed at and to a screen reader. They are kept in memory until the app closes, in one place (`src/media/transcripts.ts`), with whether they are open.

While they are on their way, the three lines of the icon write themselves, and nothing else opens. The same icon then opens and closes them, also while the audio plays. They show one after the other, as the bubble [grows](motion.md). `paragraphs.ts` breaks a long text between sentences, without changing a word. More than six lines wait behind "Ver tudo". The place of the button, or of the words being read, stays the same as the row grows: `HoldContext`, of `Scroller.tsx`.

Groq gives the words in parts, often a sentence each, with the second when each starts. While the audio plays, the part being said lights up, and a click on a part plays from there. For the keyboard, the slider of the audio does that. With one part, or with times that make no sense, it is a plain text. The time of each word would make the answer [take longer](https://console.groq.com/docs/api-reference), so the app does not ask for it.

What leaves the computer is the audio, under the fixed name `audio.ogg`, with the model (`whisper-large-v3-turbo`) and the language (Portuguese): no name, number, chat or identifier. The page only says which message it is. The Rust side (`crates/bridge/src/transcription.rs`) brings the audio by the same way as to play it, and sends it. It knows one address, `https://api.groq.com/openai/v1/audio/transcriptions`, follows no redirect, ignores proxies of the environment such as `HTTPS_PROXY`, takes no more than 25 MB of audio and 4 MB of answer, and gives up after two minutes. On a network that only has a way out through a proxy it therefore does not work. The connection uses the system's TLS and the certificates the system trusts, through [`ureq`](https://github.com/algesten/ureq).

The key, made at console.groq.com, is in [the settings](settings.md), in "Áudio". Without one, "Transcrever" leads there, and keeping the key leads back to the audio; it takes another click to send it. That section also opens the page of Groq that makes a key, in the browser. **Turn on "Zero Data Retention"** too, at [console.groq.com/settings/data-controls](https://console.groq.com/settings/data-controls): without it Groq can keep the audio for up to 30 days. The app says nothing of it, by the owner's choice of fewer words, and cannot tell whether it is on. The key goes into `groq.key`, beside the [accounts file](accounts.md), readable only by this user and not encrypted. The page sends it once and cannot read it back, only ask whether there is one; no message or error repeats it.

A failure is one short sentence with the way out: "Configurações" for the key, "Tentar de novo" for what can pass, such as no connection or too many requests, and nothing for an audio that Groq would never take. What Groq itself writes in an error is not shown.

## Not confirmed in WhatsApp

Assumed, to be compared with WhatsApp Web:

- the speeds 1×, 1.5× and 2×, and that a speed stays for the next voice message;
- that the voice message right after one that ended plays by itself also when it is from someone else;
- that arrows in an open photo go through the chat's photos and videos, left to the older one;
- that a click beside an open photo closes it;
- that a GIF waits for a click, as the videos do, and stops when it leaves the screen: in WhatsApp it may play by itself;
- that a video message recorded as a circle shows as any other video, with its own proportions, which are a square, and opens as one.

Known differences: in WhatsApp Web the bar of an audio that goes on has no time, speed or drawing, shows only out of its chat and stays after its end, a microphone turns blue when a voice message was heard, and hearing one there is told to the sender and to the account's other devices.

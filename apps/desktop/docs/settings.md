# Settings

The gear at the foot of the list opens them at **Contas**, and so does Cmd+, (Ctrl+, on Linux). They are a window over the list and the conversation, which wait behind [out of focus](plan.md) and as they were: the draft, the place of the scrolling, the open panel. No message is marked read meanwhile, although some of the chat can be seen. An audio plays on, with [its line](media.md#an-audio-out-of-its-conversation) at the foot of the window. Its X, Esc and a click around it close it. In a narrow window it takes all of the room, and the sections and the content take turns on screen.

But for **Contas**, they are for all the accounts together, only in this app, on this computer. Nothing of them goes to WhatsApp or to a runtime.

| Section          | What it has                                                                                                                                                                                                                                                                                                                                          |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Contas**       | All the accounts side by side, with their picture and state, and [adding one](accounts.md#adding-one). Below, the chosen one: its name, its number, [its color](#a-color-for-each-account), [on or off](accounts.md#on-and-off), whether it goes on with the app closed, and removing it                                                             |
| **Aparência**    | The [theme](#theme), [the color](#a-color-for-each-account), among fourteen, the [background](#background), comfortable or compact rows in the list, the drawing behind the messages, the [pace](motion.md) of what moves, and the [size](#zoom) of everything                                                                                       |
| **Conversas**    | [What Enter does, the spelling, the smileys that become emoji](#writing-and-sending), [the person's own reactions](conversation.md#emoji), how good a photo goes, and [where the downloads go](#where-the-downloads-go)                                                                                                                              |
| **Áudio**        | The microphone that [records](conversation.md#voice-messages) and [how loud](conversation.md#voice-messages), its level while it is on screen in a visible window, how fast voice messages begin to play, and the [key of Groq](media.md#voice-messages-in-words) for the transcription: keep, change or delete it. The key is not in the file below |
| **Notificações** | [What notifies](notifications.md#in-the-settings), with a sample, when it is silent, and the muted chats                                                                                                                                                                                                                                             |
| **Atalhos**      | The keys that the app has, with those that [Enter](#writing-and-sending) has for this person                                                                                                                                                                                                                                                         |
| **Sobre**        | The version of the app, looking for [a newer one](updating.md), "Versões de teste", and what an app that is not official means                                                                                                                                                                                                                       |

The owner chose these pages in a sample on 2026-12-29, in place of a list of rows that they found ugly, and has not reviewed this text yet. Nothing in them folds. Where an option can be shown, it is: a small window in each theme, the rows of a list, a square that goes and comes back at the pace, a notification that changes with its switches. Those samples have only invented people and words, always the same ones, and never a chat of an account.

The level is drawn as an audio of a conversation: the last five seconds go by, with the newest at the right. With less motion it is all as high as the voice is now. "Transcrever", in a chat, opens the same section for the key: then nothing listens until the person clicks "Testar", or a section. The key is shown as dots, because the app cannot read it back. The sample of the speed has no sound, which the microphone would hear.

The microphone is chosen by its name, because WebKit numbers them again each time the app opens. When it is not there, the one of the system records. The system tells the names only after the person allows the microphone, which it asks for when the level first shows. Nothing of what is heard for the level is kept.

"Volume da gravação" says how much louder than the microphone a voice message is recorded, from 0 to 30 dB, and starts at 20. It counts from the next recording: one that is paused goes on as it began. The level above changes at once and shows the sound with it, because that is what the others will hear. A loud voice is held back before it breaks, and the noise of the room gets louder too.

"Reduzir ruído" takes the [noise out](media.md#voice-messages-without-the-noise) of what is recorded, from the next recording on. It starts off, and the level shows the microphone without it.

"Uso caixas de som" asks the system to take out of the recording what the speakers play, from the next one on. It starts off, because on macOS the recording [can take almost a second longer to begin](conversation.md#voice-messages), and the music stops; with it off, music in the speakers is recorded too.

## A color for each account

Asked by the owner on 2026-12-29, to tell the accounts apart; this text is not yet reviewed by them. With more than one account, each one has "Cor" in **Contas**. Without a choice it has the color of the app, which is in **Aparência** and is also that of "Todas"; the first of its choices, "Igual a Todas", goes back to that. With one account there is only the color of the app.

- On the screen of an account, its color is that of the whole app.
- In "Todas", the screen has the color of the app. The open chat has that of the account that answers: the messages, the text box, and the menus and windows that open from it.
- The sign of an account always has its color, with its count over the list, in the rows and in the settings, and its [picture](media.md#profile-pictures) takes the place of the letters over the list and in the settings.

The state of a connection stays green, yellow or red. The color is never the only sign: the name of the account stays wherever [it has to be](../../../docs/decisions.md).

In the code, `AccountColor` in `src/settings/Colors.tsx` is the choice of one account; `src/tint.tsx` gives a color to a part of the screen, and the end of `src/theme.css` lists what comes from it.

The colors are bright ones, chosen by the owner on the same day in place of the six softer ones that there were. The bubbles of the owner and the signs are as dark in every color, and words in that color are never too dark to read; in the [light theme](#theme), never too light. "Neutro" is white in the dark theme and almost black in the light one. A color that the app no longer has, such as "Areia", is as no choice.

## Theme

Asked for by the owner on 2026-12-29, who approved it in a sample; this text is not yet reviewed by them. "Tema", the first of **Aparência**, changes it at once: "Claro", "Escuro" or "Automático". `theme` in the file is `dark`, which is also for who never chose, `light`, or `auto`, which is as the system and changes with it, also while the app is open.

- Every color of `src/theme.css` that is not the same in both is `light-dark(…)`, with the light one first. Which one counts comes from `color-scheme`, which `[data-theme]` gives to the page. So the fields and menus that the system draws follow it too, and any part of the page can have the other theme with one line, as each sample of "Tema" does.
- In the light theme, words in the color of the app are a dark shade of it, and what is drawn in it, as the wave of an audio not heard yet, stays close to the color itself. So that wave has less contrast with its bubble, 1.6 in lime, than the 3 usual for a drawing: the owner preferred the color itself, and the play button and the name for a screen reader say it too. Yellow and lime, the lightest ones, keep more of their color in words, bubbles and lines than the others, or they would look brown (asked for by the owner on the same day).
- The contrast that `test/guards.test.ts` asks for is of both themes, on each background and in each color.
- The Rust side puts the window in the theme, with its title bar, dialogs and menus, and says the choice to the page before it is drawn. In `auto`, macOS tells the window by itself. On Linux, the app reads `color-scheme` of the desktop (`org.gnome.desktop.interface`), because GTK 3 and WebKitGTK do not; a GTK theme whose name ends in `-dark` is dark too, as WebKitGTK takes it.

## Background

Asked for by the owner on 2026-12-29, who has not reviewed this text yet. "Fundo" is the color behind everything: "Puro", black or almost white, which is also for who never chose, "Cinza", "Ameixa", "Oceano", "Floresta", "Terra" and "Íris". The choice is one for both [themes](#theme), and each has its own shade of it. It is of the whole app, and no account has one of its own. In the code they keep their first names, of the dark theme.

Each one is four values for each theme at the start of `src/theme.css`, and every other color works itself out from them. The window is there before its page, so the Rust side has the first of the four too, gives it to the window, and names the choice to the page before it is drawn: another color never shows for a moment. To take one away, delete its line in `src/settings/Colors.tsx`, `src/bridge.ts`, and `preferences.rs` (two), and its rule in the theme: `test/guards.test.ts` says what was forgotten, for a color too.

## Writing and sending

Asked for by the owner on 2026-12-29, who approved the five in a sample and has not reviewed this text yet. The owner asked for the good options of WhatsApp Web. No WhatsApp was opened to compare, so what is marked as our choice may differ there. The sound is in **Notificações**, and the others are in **Conversas**.

| Option                               | At first | What it does                                                                              |
| ------------------------------------ | -------- | ----------------------------------------------------------------------------------------- |
| `enterSends`                         | On       | Enter sends. Off, Enter breaks the line, and Cmd+Enter (Ctrl) sends                       |
| `spelling`                           | On       | The system [underlines](#spelling) the words that it does not know                        |
| `smileys`                            | On       | A `:)` that is typed [becomes 🙂](conversation.md#a-face-that-is-typed)                   |
| `photoQuality`, `standard` or `high` | Standard | How large and good [a photo goes](conversation.md#photos-videos-audio-and-documents)      |
| `soundSent`                          | Off      | [A sound](conversation.md#a-sound-when-it-is-sent) when what was written here is accepted |

The first three are the same in every box that a message is written in: the message, which is also the caption, the edit, and the text of a forward (our choice). `useTextBox` in `src/conversation/box.ts` has them. Shift+Enter breaks the line in both cases, and an Enter that takes a suggested emoji never sends.

### Spelling

It is the checker of the system, with its dictionaries. The app downloads nothing, and no word is ever changed: the boxes have `autocorrect="off"`. The web view has it off by itself, on both systems (measured on macOS 27.3 and on WebKitGTK 2.52). `src-tauri/src/spelling.rs` turns it on before the page opens, and the `spellcheck` of each box says whether it is for it. So the option counts at once, also for what is already written.

- **macOS**: `WebContinuousSpellCheckingEnabled`, in the defaults of this app alone. The languages are those of the system settings. The checker does not touch what the system itself changes as one types, such as a straight quote into a bent one, or the replacements that the person made there: they are as before.
- **Linux**: the languages of the system that have a dictionary (Hunspell, Aspell or another one of Enchant), and always Brazilian Portuguese if it is there. A word is right when one of them knows it. Without a dictionary, such as `hunspell-pt-br`, nothing is underlined. Left to itself, on a system in English, WebKitGTK would take the English one and underline all of a text in Portuguese.

## Zoom

Asked for by the owner on 2026-12-29, who has not reviewed this text yet. Cmd and +, − or 0 (Ctrl on Linux) make everything in the window larger, smaller, or as it was, from anywhere; "Tamanho", in **Aparência**, does the same. The steps are 80, 90, 100, 110, 125 and 150%. It is kept with the other choices, and the window opens with it.

It is the zoom of the web view itself, the same on both systems. So letters and photos stay sharp, a large zoom in a small window shows one pane at a time, and what the page measures stays in its own pixels. The Rust side sets it: before the page is drawn, and as it keeps the choice. The page needs no permission for it. The list and the conversation stay where they were.

The buttons of the window on macOS are of the system, and never grow. The Rust side tells the zoom to the style sheets there, in `--zoom`, so that [the strip](plan.md#the-strip-along-the-top) they are in keeps its size too.

## Where the downloads go

Asked for by the owner on 2026-12-30, who approved it in a sample and has not reviewed this text yet. "Pasta" is where [a file that is downloaded](media.md#a-saved-file) goes: the folder of the system, until "Mudar" chooses another. "Perguntar onde salvar", which starts off, asks for the place of each one.

The folder is in `downloads.json`, beside the file below and as private. The page hears only its name, never where it is, and cannot say another: only the system's dialog does.

## Where they are kept

`preferences.json`, beside the [accounts file](accounts.md), readable only by you. It has only these choices, with the name that the system gives to the chosen microphone, the number of each account that has a color, and [the emoji used of late](conversation.md#emoji), those of the person's own row of reactions and the skins chosen, and the IDs of the [messages that nobody confirmed and the person saw](agents.md#what-needs-the-person): no name of an account, chat or message, and not where an emoji went. The color of an account that leaves the accounts file stays there and does nothing. A choice counts at once, and goes back, with a warning, when it cannot be kept.

A file that is missing or damaged is the defaults, and never stops the app from opening. A value that is missing, or that this version does not know, is the default one, and the others stay. The next choice writes the whole file again.

The window has no access to files: it has one command that reads the choices and one that keeps them, and the Rust side refuses what is not one of them.

## Add an option

1. A field in `Preferences`, and its value in `Default`, in `crates/bridge/src/preferences.rs`.
2. The same field in `PreferenceValues`, in `src/bridge.ts`.
3. A line in its section, in the file of that section in `src/settings`, with the controls of `controls.tsx`: `Switch` for on and off, `Either` for one value of a few, `Cards` for one of a few with a picture of each, and `Option` around anything else. By the owner's rule, it is an icon, a word or two and the control, without a sentence that explains it: when the words say less than the whole, `full` is for screen readers and for the mouse. A new section is a line in `sections`, in `Settings.tsx`. When it is only of the look, `dress` in `src/settings/preferences.ts` puts it on the root element, for the style sheets.

A key that is added, changed or removed changes the list of "Atalhos" too, in `Shortcuts.tsx`.

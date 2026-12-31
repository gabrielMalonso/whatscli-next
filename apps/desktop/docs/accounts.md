# Accounts

**Configurações > Contas** turns each account on and off, changes its name, says whether it goes on with the app closed, removes it, and adds another. A change counts at once.

## The first one

Without any account, the app opens at the QR, in all of the window (owner, 2026-12-30). Below it, "Saiba mais" opens [what an app that is not official means](app-nao-oficial.md) in the browser, at an address that is fixed in the app. All of [adding one](#adding-one) holds here too, but for this:

- **It asks for no name.** Once the phone confirms, the account is called "WhatsApp" and opens at once. The settings change the name. From the second one on, the app asks.
- **An app that ended after the phone confirmed** goes on by itself the next time it opens.
- **After the person removes the last account**, the same page waits with "Mostrar o QR": who has just left may want no other, and until then nothing is turned on. The next time the app opens, the QR is there.
- **An accounts file that cannot be read is not the same as no account**: the app says what is wrong, and shows no QR.

The chats can be used while the others come. A thin line under the name of the list says how much of the history is here. The percentage is the one that WhatsApp gives, from [the journal](../../../docs/operations/runtime.md#inspect-connection-and-events) of the runtime; until it gives one, the line only moves. It goes when all is here, or when nothing more came for 2 minutes, the time after which the runtime too stops waiting. It is there after each account that the app adds, and never for the others.

## Adding one

"Adicionar conta", in [the settings](settings.md), shows the QR for the phone to read, or a code to type in it when the person prefers to give the number. Once the phone confirms, the app shows the number that WhatsApp gave, asks for a name, and the account comes [over the list](../README.md#the-accounts).

- **It is an account of the CLI**, of this computer, with a name of its own: `app-1`, `app-2` and so on, the first that is free. Agents use it with `--account app-1`.
- **With a long user name it goes in a shorter place.** The path of a runtime's socket has at most 100 bytes, and on macOS a user name of 24 letters or more, or of 23 from `app-10` on, takes it past that. Only then the account is in `~/.whatscli/app-1`, with the same protections, and the accounts file has its `dataDir`: agents use it with `--data-dir ~/.whatscli/app-1`. A name is given only when it is free in both places, and no account moves. When not even that path fits, the app says so at once.
- **Until it has a name it is in no list.** Given up before the phone confirms, its runtime stops, and the next one to be added takes its directory: nothing is erased. Once the phone has confirmed, only the name is missing, also when the app ended there: "Adicionar conta" then goes straight to it.
- **The number is the one of WhatsApp**, never the one that was typed.
- **A QR that ends gives its place to the next one**, for as long as the window is seen. With the window hidden for 5 minutes, and nothing read by the phone, the runtime stops and "Mostrar o QR" asks for another.
- **Without internet** the place of the QR says so, and the app goes on by itself when it is back. It says so from the second failure in a row, because the first can be only the end of the last QR.
- **An account that the app already has** is not added twice: the new link leaves the phone, and the one that was there stays. The window says which one it is, and "Abrir conta" shows it.
- **The QR and the code link the account to whoever has them.** They come through the private socket, are only on screen, and are in no file, log or diagnostic. An older whatscli-next would write the QR to a private file, once: the app then asks to update it.

## When the phone took it out

Someone chose "Sair" for this computer on the phone, or the phone was not used for 14 days. In place of the chats of that account the app says "O celular desligou este computador", with "Ler o QR de novo" (owner, 2026-12-30; the owner has not reviewed the details yet). The button shows the same QR as [the first account](#the-first-one), with "Usar o número".

- **It is the same account.** Its name, color, order, settings, drafts and chats stay, and it opens by itself once the phone confirms. The history that the phone sends again adds what came meanwhile.
- **Only the same number.** With another phone the app says "Outro número leu o QR", and nothing changed here. The runtime refuses it [before it is linked](../../../docs/internals/overview.md#linking-the-same-account-again).
- **"Cancelar", another account on screen, or the end of the app** leave it as it was, for another time. So does a window hidden for 5 minutes.
- **Nothing goes out by itself after it.** The texts that waited for a connection go [back to their boxes](conversation.md#without-a-connection), and the marks that waited are given up.
- **Only for an account of this computer**, whoever turned it on. One of another computer says "Sem WhatsApp", as before: it is linked again [there](../../../docs/operations/runtime.md#linking-the-account-again).
- **When the runtime is older than this**, and the app turned it on, the account offers "Ligar" first, which stops that runtime and starts the one of the app.

## On and off

|                       | On this computer                                                                                                             | On another one (`ssh`)             |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| **The app opens**     | It turns on the runtime of each active account that is off, or, without any account, that of [the first one](#the-first-one) | It only connects                   |
| **The app ends**      | It turns off what it turned on, but the accounts with "Continuar com o app fechado"                                          | It only disconnects                |
| **"Ligada" off**      | The account stays over the list, faded; its runtime stops if the app turned it on                                            | It leaves the app; agents go on    |
| **Remover**           | It leaves the app, and the phone when the app made it or the person ticks that choice                                        | It leaves the app, never the phone |
| **The window closes** | On macOS nothing: the Dock brings it back. On Linux that ends the app                                                        | The same                           |

- **What the app turned on** is in `runtimes.json`, beside the accounts file: the directory and the process. An app that crashed finds there, the next time it opens, what is still its own. A runtime that was already on, of an agent, a terminal or a supervisor, is never turned off: the settings say "Ligada por fora do app" while the account is on. Only in the directory of an account that is being added, which the app chose and no list has, whatever is on is the app's.
- **Nothing starts with the computer.** WhatsApp takes out a linked device after [30 days without use](https://faq.whatsapp.com/378279804439436/), and all of them when the phone itself is not used for more than 14 days.
- **It runs `start` of the CLI, without other options.** An account that needs `--allow-jid` or `--offline` must be turned on outside, before the app opens, or be off in the app.
- **It never makes an account in a directory that has none**, such as a mistyped one, but in the one of an account that is being added.
- **When the app [changes its version](updating.md#the-change)**, what it turned on from inside itself stops and comes back, also the accounts with "Continuar com o app fechado". Their directories are in `paused`, in the same file, until they are on again.
- **A runtime that stops while the app is open stays off**, because someone can be upgrading it. "Ligar" turns it on.
- **While something is being sent**, an account is neither turned off nor removed. When the app ends then, that runtime goes on to finish it, and stops the next time the app ends.
- **Removing deletes no history.** The data directory of the account stays as it is, with its messages, media and old credentials.
- **Leaving the phone** counts only when WhatsApp confirms it. Without that the account stays, and the person can take it out of the app alone.

## Their order

An account is dragged along its row over the list, also one that is off (owner, 2026-12-29, who has not reviewed this text yet). "Todas" stays where it is. With the keyboard on an account, Alt+← and Alt+→ (⌥ on a Mac) move it, and a screen reader hears its new place.

- **The order is that of the rows of the accounts file**, so it is the same over the list, in **Contas** and in the search window, and stays after the app closes. The app moves whole rows, and only when its list and the file have the same accounts: after a change by hand, nothing moves until the app opens again, and it says so.
- **Nothing else changes with it**: no account is turned on, off or connected again, each keeps its color, and what is on screen stays, also when the first account was there only for being the first.
- **A click stays a click** until the mouse goes 4 px. Esc, or letting go away from the row, puts the account back.
- Where the accounts do not fit, the row scrolls while one is held near its end.

## Where the CLI is

A runtime that is on is always the one used. When there is none, the app takes the first of these:

1. **The folder of whatscli-next that the person chose**, which must be built. It is kept in `runtimes.json`, as `cli`, and runs with the Node.js of the computer. When it is gone the account says so, with a button to show another.
2. **What came inside the app**: the runtime and its Node.js, always both, in `Contents/Resources/runtime` of the `.app`. When one of its programs is missing, or other users can change it, the account does not turn on: the app takes no other in its place.
3. **What is installed on the computer**, only in an app that brings none, as the plain executable of `pnpm app` and `pnpm app:build`. The app looks for `whatscli` in `PATH` and in the usual places of programs, and for a Node.js 24.18 or later 24 there, in Homebrew, nvm, fnm, mise and Volta. When it does not find the CLI, the account says so, with a button to show its folder.

It runs `node CLI --data-dir DIRECTORY start`, where `CLI` is `cli.js` inside the app or `dist/src/cli.js` of a folder, and nothing else of it.

- **The CLI of the computer can be of another version** than the runtime inside the app. Both open the same data directory, one at a time. Each ignores what it does not know there, and a runtime refuses, without a change, a database whose [schema](../../../docs/internals/storage.md#schema) is newer than its own: the account then does not turn on. A command that is newer than the runtime that is on is refused by it.
- **With "Continuar com o app fechado"**, the runtime goes on from inside the `.app`. Do not replace, move or delete the app before you turn that account off, or its runtime can fail.

## The file

The app reads `accounts.json` when it opens, and changes in it only what the person changes in the settings: the rest stays as it was written. Without it there is no account, and the app makes it with [the first one](#the-first-one). It is in the app's data directory:

- macOS: `~/Library/Application Support/com.gabrielmalonso.whatscli-desktop/`
- Linux: `~/.local/share/com.gabrielmalonso.whatscli-desktop/`

`WHATSCLI_DESKTOP_SETTINGS=/path/to/file` names another file.

```sh
dir="$HOME/Library/Application Support/com.gabrielmalonso.whatscli-desktop"   # macOS
mkdir -p -m 700 "$dir"
install -m 600 docs/accounts.example.json "$dir/accounts.json"   # then edit it
```

It must be a regular file, yours, and closed to other users (`chmod 600`). See the [example](accounts.example.json), with invented values.

| Field           | Meaning                                                                                                                         |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `name`          | What the app shows                                                                                                              |
| `expectAccount` | The account's phone number with country code. Required, and different for each account                                          |
| `account`       | The CLI's `--account` name. Or use `dataDir`, never both                                                                        |
| `dataDir`       | The CLI's `--data-dir`, as an absolute path on the machine of the runtime                                                       |
| `ssh`           | A host of your SSH configuration, when the runtime is on another machine (Linux, for `account`). Leave it out for this computer |
| `active`        | `false`: off in the app. Left out, it is on                                                                                     |
| `keepRunning`   | `true`: its runtime goes on when the app ends                                                                                   |
| `addedHere`     | `true`: the app itself made it, so removing it takes it out of the phone too                                                    |
| `notifications` | What a notification says: `text`, `name` or `off` ([notifications](notifications.md)). Any other value counts as `name`         |

There is no field for a password or key: any unknown field is refused, and then no account opens. A version of the app from before a field refuses it too: to go back to it, remove the line.

## What the app does with an account

- **Another machine**: it runs the system's `ssh` with your own configuration, without prompts, and forwards only that account's control socket into a private temporary directory. With `account`, it first asks the host for its state directory. It reconnects after a drop. The tunnel ends with the app, even if the app crashes or is killed. Any `LocalForward` in your configuration for that host is opened too, so two accounts on such a host conflict: use a `Host` entry without it.
- **The number**: before anything else, and again after every reconnection, the app asks the runtime which account it holds. If it is not `expectAccount`, it reads nothing from it. Every later read and action also names the expected account, so the runtime itself refuses a mismatch.
- **Closed lists**: what reads (`ReadCommand` in `crates/bridge/src/protocol.rs`), what acts (`ActionCommand` in `action.rs`), the files (`download` and `send-media`), and what stops, pairs or unlinks the account itself (`PowerCommand` in `power.rs`, which the interface cannot reach by name). Any other command is refused before a socket is opened.

## Hearing of a change

The app asks each runtime to answer when [something changes](../../../docs/internals/overview.md#hearing-of-a-change) (`events` with `waitMs`), so a message is here in a few milliseconds and an account without news costs almost nothing. The request has a connection of its own, so it takes no turn from the reads of the interface, and it ends with the account.

- **With the window visible**, a request waits up to 10 s, and the next one leaves 200 ms after an answer: what comes in between is one change. A link that died without a word is noticed 18 s later at most, before the keepalive of `ssh`, which takes 30 to 40 s.
- **Hidden**, it waits up to 25 s, and the first change after a wait with nothing is still told at once, for the notifications. So is what came right after it. While changes go on, the next request leaves only after 10 s, so a busy account wakes the computer no more than it did when the app read every 10 s. Showing the window reads at once.
- **A runtime from before `waitMs`** answers at once, without `waitedMs`. It is read every second, or every 10 s while hidden, for as long as that process lives.
- **With too many waits there** (`too-many-event-waits`), the app reads at the same intervals for 30 s and then tries to wait again. The account stays connected.
- **After the computer slept**, an answer that took longer than its limit is from before, so the app reads again without waiting.

## When an account does not connect

The app tells these cases apart, and shows a command for you to copy and run, which it never runs, or a button for what it does itself. An account that the app turned on never shows a command: whoever has it only in the app knows no terminal. Nor does one that the app added, unless something else turned on a runtime that is too old, which the app must not stop.

| Case                                        | How it knows                                                                                                                                                        |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SSH failed                                  | `ssh` ended; its last line is shown                                                                                                                                 |
| No CLI account at that path (this computer) | The directory does not exist                                                                                                                                        |
| Runtime stopped (this computer)             | The directory exists, and nothing listens on its socket. "Ligar" turns it on                                                                                        |
| No CLI on this computer                     | It is not in the folder that was chosen or, in an app that brings none, in the usual places. "Escolher a pasta" shows where it is                                   |
| No account, or runtime stopped (over SSH)   | SSH reports both the same way, so the app says it cannot tell, with a command that can                                                                              |
| No number paired                            | The runtime answers without a linked account. One of the app is to be removed and added again                                                                       |
| Runtime too old                             | It ignores an option the app needs. With no chat stored this cannot be seen, and the app connects. One that the app turned on has "Ligar", which starts the new one |
| Another number                              | The runtime holds an account that is not `expectAccount`                                                                                                            |
| The phone took it out (this computer)       | WhatsApp said so to the runtime. "Ler o QR de novo" [links it again](#when-the-phone-took-it-out)                                                                   |

# Updating

The app brings its own newer versions (asked for by the owner on 2026-12-30, with the screens; the owner has not reviewed this text yet). Nobody downloads a disk image twice.

- **It looks** as it opens and once a day after that, and brings a newer version without a word.
- **When it is here**, one line stands at the foot of the list: "Versão nova pronta · Reiniciar". A click ends the app, opens it again and the new version goes in.
- **Without a click it goes in the next time that the app opens**, before any account is on.
- **If it does not go in**, this version goes on, its accounts come back, and the line says "Não deu para atualizar · Tentar de novo". It is not tried again without a click, or until a newer one comes.
- **Without internet, or when GitHub does not answer**, nothing is said, and it looks again later.
- **While something is being sent**, the click does nothing but say so. What was written and did not go [stays](conversation.md#what-was-written-outlives-the-app).

**Configurações > Sobre** says which version this is, looks for another one at once, and has "Versões de teste": who turns it on also gets the versions that are not for everyone yet. Who turns it off stays with the version they have until the one for everyone passes it. There is no way back to an older version, because an older app may not know the database of a newer one.

While it looks, "Sobre" says "Procurando…" and then, if there is a newer one, "Baixando a versão nova…". Who clicked "Procurar", or changed "Versões de teste", also hears that there is none, or that nobody answered. The foot of the list stays silent until the version is here.

## What leaves this computer

Two questions, both to GitHub and equal in every copy of the app: `latest.json` of the latest release or, for who tests, the list of the releases. And the package, from the releases of this repository and from nowhere else. No identifier, no number, no count and not even the version that asks: only the name `WhatsNext`, because GitHub answers nobody without one. As any server, GitHub sees the address of the network.

For who tests, the largest `app-v…` with a `latest.json` is the newest one. Another release of the repository, such as the font with the emoji, is never a version.

## What makes a package good

`latest.json` is signed by nobody, so nothing in it is believed alone. Before anything stops, the app asks, of what it has on the disk and not of what it once downloaded:

1. **The signature** of the package, by the [key of the updates](releasing.md#the-key-of-the-updates), whose public half is in the app. The number of the version is inside the signature, so an older package cannot be announced as newer.
2. **What comes out of it**: the identifier of this app, that same number in its `Info.plist`, larger than this one, and the runtime and Node.js inside.
3. **The signature of Apple**, whole, and of the maker of this app.
4. **That it begins**: the new app and its Node.js each say their version, in less than a minute. With `--version` the app ends before it reads or makes anything.

The updater of Tauri does the first one and opens the package. It never writes over the app: it fills an empty folder beside it. So it never comes to ask for the password of the Mac, which it does when it cannot write.

## The change

It happens in one place, as the app opens (`crates/bridge/src/swapping.rs`), with nothing on the screen for some seconds. The version that waits is in the private folder `updates`, beside the accounts file.

1. Nobody else may run from inside this app: another window of it, or a runtime that someone else turned on with what is in it. The app stops neither. It waits a little, and then leaves the change for another time.
2. "Tried" is written down. An app that ended in the middle does not try again by itself.
3. The new app is made ready in `.whatsnext-update`, beside this one, and checked. The accounts are still on.
4. The accounts to bring back are written down. Then the runtimes that this app turned on, and that run from inside it, are asked to stop, and it waits for their processes to be gone. One that does not answer, or does not go in 25 seconds, is not killed: the change is given up.
5. The two apps change places in one step of the file system. Whatever happens, one of them is there, whole, with the name that the person gave it.
6. The new version opens. Before it turns any account on it crosses a line, which is a file that only one of the two can move. If it ends before that, or never begins, the older one takes the file and its place back. **After it, never**: the database can already be of the new version.
7. Once the accounts are on again, the older app is removed.

When the app, or the Mac, ends in the middle, the next app to open is whole, and turns on what had stopped. Until somebody opens it, the accounts with "Continuar com o app fechado" stay off: nothing starts with the computer.

A runtime cannot say that it is sending something, so an agent that sends through the CLI at that moment is treated as with any `stop`: what was not confirmed is kept as uncertain, and is never sent again.

## Where it does not update

Only an app with its runtime inside, signed with the certificate of its maker, in a folder where the person can write and on a disk that can do step 5, which every disk that macOS formats now can. Not in the disk image, nor from where macOS runs what nobody moved, nor the plain executable of `pnpm app:build`, nor on Linux: there "Sobre" only says the version. The same would go for a build with `src-tauri/updates.pub` empty.

## Trying it

The tests of `crates/bridge/tests/swapping.rs` end the app at each step, and those of `src-tauri/src/updating.rs` have a GitHub of their own. For the real thing on a Mac, a build can be given another key and another server, both for the test:

```sh
WHATSCLI_UPDATE_TEST_KEY="$(cat test.key.pub)" WHATSCLI_UPDATE_TEST_SERVER=http://127.0.0.1:47653 pnpm app:build
```

They are read as the app is built and never as it runs, so nobody can turn an app that is out to another server. `pnpm app:release` refuses to publish with either one set.

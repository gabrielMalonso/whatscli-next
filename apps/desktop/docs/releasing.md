# Releasing a version

One command makes a version of the app, tests it and publishes it on GitHub. It runs on the owner's Mac, and not in GitHub Actions (owner, 2026-12-31): the keys of Apple stay on that Mac, GitHub keeps no secret, and nobody waits for a macOS machine there.

The first version, 0.1.0, is out for who tests since 2026-12-31. No page links to a download yet: that waits for the word of the owner.

## A version

1. **Give it a number**, in a pull request: `version` in `apps/desktop/Cargo.toml`, then `cargo update --workspace` for the lock file. That is the only place. The app, macOS and the updates take it from there.
2. **Write the notes** in a file outside the repository: short, in simple Portuguese, what changed for who uses the app. They are public. A person or an agent writes them, never the command.
3. **On the Mac**, on the commit of `main` that goes out, with what the [disk image](disk-image.md#making-it) asks for and `gh` signed in:

   ```sh
   export NOTARY_KEY=/path/of/the/key.p8 NOTARY_KEY_ID=… NOTARY_ISSUER=…
   export UPDATE_KEY=~/.whatsnext/updates.key   # and UPDATE_KEY_PASSWORD, if it has one
   pnpm app:release --notes notes.md
   ```

   It is now out for who tests, as a pre-release.

4. **Try it.** Then give the same files to everyone, without making them again:

   ```sh
   pnpm app:release --promote 0.2.0
   ```

`--rehearse`, with either one, does everything and writes nothing on GitHub. With `--notes` it also takes a commit that is not in `main` or has no green CI, and says so. It asks Apple to notarize, as a real one does.

## Why the number has no "beta"

A version is three numbers, as 0.2.0. Whether it is a test is said by its release on GitHub, not by its name: a version that was approved keeps its files, so an app called `0.2.0-beta.1` inside would be `0.2.0-beta.1` for everyone. macOS also asks for numbers alone in an app, and the updates of Tauri compare them. A test that did not go well keeps its number, and the next one takes another: 0.2.1.

The tag is `app-v0.2.0`: the CLI, in the same repository, has a version of its own.

## What it checks

The first problem stops it.

1. **The start.** No file outside the commit, a commit of `main` whose "All checks" passed, a number larger than any that was used, `gh` with permission to publish, no draft left behind, no other release that GitHub could call the latest, and both halves of [the key of the updates](#the-key-of-the-updates), which must go together.
2. **The image**, from [`pnpm app:dmg`](disk-image.md), with the dependencies of the lock files. Then what a Mac asks of a download: the notarization of the image and of the app copied out of it, its signature, and its number.
3. **The signed app, with the database of an older version.** It opens with an invented account and must read its chats, bring the database to this version and end in order ([the test](../e2e/README.md#the-app-with-its-runtime-inside)). It uses a home of its own and no network, and macOS keeps it out of the real accounts. A window opens for some seconds.
4. **[What the updates need](#what-the-updates-need).** The signature must be of the key inside the app, `latest.json` must say what the files are, and the app that comes out of the package passes the last part of step 2.
5. **The draft.** The files go to a draft, which nobody else sees, come back, and must be the same, by their SHA-256, and pass steps 2 and 4 again. Only then the draft becomes a pre-release.

`--promote` brings the files down again, compares them with the `SHA256SUMS` that went with them, repeats steps 2 and 4, and changes only the mark on the release.

When something fails, there is at most a draft. The command says so, and how to remove it: it never removes one by itself. A version that is out is never changed: publish the next one.

## Over SSH

There the keychain is locked, so `codesign` and `gh` fail. Do not unlock it. Give the command to the session with a screen, where it is open: the owner must be signed in on the Mac. From `apps/desktop`, in a shell that finds `node`, `pnpm`, `cargo` and `gh`, with the variables exported and the whole path of the notes in `notes`:

```sh
umask 077
job=$(mktemp -d)
cat > "$job/job.plist" <<END
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>app-release</string>
<key>ProgramArguments</key><array>
<string>$(which pnpm)</string><string>app:release</string>
<string>--rehearse</string><string>--notes</string><string>$notes</string>
</array>
<key>WorkingDirectory</key><string>$PWD</string>
<key>EnvironmentVariables</key><dict>
<key>PATH</key><string>$PATH</string>
<key>NOTARY_KEY</key><string>$NOTARY_KEY</string>
<key>NOTARY_KEY_ID</key><string>$NOTARY_KEY_ID</string>
<key>NOTARY_ISSUER</key><string>$NOTARY_ISSUER</string>
<key>UPDATE_KEY</key><string>$UPDATE_KEY</string>
</dict>
<key>StandardOutPath</key><string>$job/log</string>
<key>StandardErrorPath</key><string>$job/log</string>
<key>RunAtLoad</key><true/>
</dict></plist>
END
launchctl bootstrap "gui/$(id -u)" "$job/job.plist"
tail -f "$job/log"                                                  # Ctrl+C when it ends
launchctl print "gui/$(id -u)/app-release" | grep 'last exit code'  # 0 is good
launchctl bootout "gui/$(id -u)/app-release"; rm -r "$job"
```

This is a rehearsal. To publish, take `--rehearse` out; `--promote` goes the same way, with its own arguments.

Not with `launchctl submit`: that one runs a command again each time it ends.

## The key of the updates

The app takes a version only with a signature of this key. It is of Tauri, not of Apple, and only the owner has it. **Whoever installed the app gets no other version if it is lost, and there is no way to give the app another key but a new disk image by hand.**

The owner made it on 2026-12-31. This is how, once, on the Mac that publishes, from `apps/desktop`:

```sh
mkdir -m 700 -p ~/.whatsnext
pnpm tauri signer generate -w ~/.whatsnext/updates.key    # asks for a password: Enter twice for none
chmod 600 ~/.whatsnext/updates.key
```

- **The private half**, `~/.whatsnext/updates.key`, stays on that Mac, outside of any repository, and a copy of what is in it goes to the app Senhas, with its password if it has one. No agent and no command prints it.
- **The public half**, `~/.whatsnext/updates.key.pub`, is one line. It goes in `apps/desktop/src-tauri/updates.pub`, in a pull request. It is there since 2026-12-31. With that file empty the app would update nothing, and nothing could be published.

Never make it again. The keys of tests are others, and are thrown away.

## What the updates need

Three files go out with the image. The command makes them from the app that came out of it, already with Apple's answer, and they pass through the same draft, sums and checks.

| File                       | What it is                                                                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `WhatsNext.app.tar.gz`     | The app                                                                                                                                   |
| `WhatsNext.app.tar.gz.sig` | Its signature by the key of the updates, with the number of the version in it                                                             |
| `latest.json`              | The number, the notes, the date, and for `darwin-aarch64` the text of the signature and the address of the first file, with the tag in it |

[The app looks](updating.md#what-leaves-this-computer) at `releases/latest/download/latest.json`, which `--promote` changes, or, for who tests, at the list of the releases.

**A release of anything else is always a pre-release**, as [the font with the emoji](../src/fonts/README.md#the-emoji) is. As the latest one, it would hide the app from everyone. The command refuses to go on while there is one.

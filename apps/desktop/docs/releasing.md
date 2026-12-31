# Releasing a version

One command makes a version of the app, tests it and publishes it on GitHub. It runs on the owner's Mac, and not in GitHub Actions (owner, 2026-12-31): the keys of Apple stay on that Mac, GitHub keeps no secret, and nobody waits for a macOS machine there.

Nothing is out yet, and no page links to a download: the first version waits until the app knows how to update itself, and for the word of the owner.

## A version

1. **Give it a number**, in a pull request: `version` in `apps/desktop/Cargo.toml`, then `cargo update --workspace` for the lock file. That is the only place. The app, macOS and the updates take it from there.
2. **Write the notes** in a file outside the repository: short, in simple Portuguese, what changed for who uses the app. They are public. A person or an agent writes them, never the command.
3. **On the Mac**, on the commit of `main` that goes out, with what the [disk image](disk-image.md#making-it) asks for and `gh` signed in:

   ```sh
   NOTARY_KEY=/path/of/the/key.p8 NOTARY_KEY_ID=… NOTARY_ISSUER=… pnpm app:release --notes notes.md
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

1. **The start.** No file outside the commit, a commit of `main` whose "All checks" passed, a number larger than any that was used, `gh` with permission to publish, no draft left behind, and no other release that GitHub could call the latest.
2. **The image**, from [`pnpm app:dmg`](disk-image.md), with the dependencies of the lock files. Then what a Mac asks of a download: the notarization of the image and of the app copied out of it, its signature, and its number.
3. **The signed app, with the database of an older version.** It opens with an invented account and must read its chats, bring the database to this version and end in order ([the test](../e2e/README.md#the-app-with-its-runtime-inside)). It uses a home of its own and no network, and macOS keeps it out of the real accounts. A window opens for some seconds.
4. **The draft.** The files go to a draft, which nobody else sees, come back, and must be the same, by their SHA-256, and pass step 2 again. Only then the draft becomes a pre-release.

`--promote` brings the files down again, compares them with the `SHA256SUMS` that went with them, repeats step 2, and changes only the mark on the release.

When something fails, there is at most a draft. The command says so, and how to remove it: it never removes one by itself. A version that is out is never changed: publish the next one.

## Over SSH

There the keychain is locked, so `codesign` and `gh` fail. Do not unlock it. Give the command to the session with a screen, where it is open: the owner must be signed in on the Mac. From `apps/desktop`, in a shell that finds `node`, `pnpm`, `cargo` and `gh`, with the three variables exported and the whole path of the notes in `notes`:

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

## What the updates will need

The app does not update itself yet. When it does, three more files go in the folder `upload` of `publish`, in `scripts/app-release.ts`, before `SHA256SUMS` is written. The draft, its check and `--promote` then take them as they are.

| File                       | What it is                                                                                                                                                                               |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WhatsNext.app.tar.gz`     | The app that `pnpm app:dmg` leaves in `target/app-dmg/content`, after Apple's answer is in it                                                                                            |
| `WhatsNext.app.tar.gz.sig` | Its signature by the key of the updates, which is of Tauri and not of Apple (`tauri signer`). That key also stays on the Mac. Without it, no installed app takes another version         |
| `latest.json`              | The number, the notes, the date, and for `darwin-aarch64` the text of the signature and the address of the first file, which has the tag in it and so is known before the release is out |

Where the app looks:

- **Everyone:** `latest.json` of the release that GitHub calls the latest one (`releases/latest/download/latest.json`). `--promote` is what changes it.
- **Who tests:** GitHub never calls a pre-release the latest one, so this needs another address. The simplest is to ask the API for the list of releases and take the `latest.json` of the largest `app-v…`, pre-release or not: there is no second file to keep up to date.

**A release of anything else is always a pre-release**, as [the font with the emoji](../src/fonts/README.md#the-emoji) is. As the latest one, it would hide the app from everyone. The command refuses to go on while there is one.

# The disk image

`WhatsNext.dmg` is how a person installs the app on a Mac with Apple silicon: open it, drag WhatsNext to "Aplicativos", open it there. The app is signed and Apple notarized it, so macOS asks only whether to open what came from the internet.

It is not published yet: do not link to one. [Releasing a version](releasing.md) says how it will be. From then on [the app updates itself](updating.md).

## Making it

On a Mac with Apple silicon, with what the [README](../README.md#install-and-use) asks for and Xcode:

```sh
pnpm --dir ../.. install --frozen-lockfile --ignore-scripts
pnpm install --frozen-lockfile --ignore-scripts
NOTARY_KEY=/path/of/the/key.p8 NOTARY_KEY_ID=… NOTARY_ISSUER=… pnpm app:dmg
```

It builds the app, puts [the runtime and Node.js](../README.md#install-and-use) inside, signs, asks Apple to notarize, and leaves `target/release/bundle/dmg/WhatsNext.dmg`. It needs:

- **A "Developer ID Application" certificate**, the only one of its kind in the keychain, which must be unlocked. Over SSH it is locked, and `codesign` fails: run it from a session with a screen, or [give it to one](releasing.md#over-ssh).
- **A key of the App Store Connect API**, with the role Developer. The command gives its path to Apple's `notarytool`, and never reads, copies or prints it.
- **Some minutes**, for Apple. It looks twice: at the app, which then carries the answer after it leaves the image, and at the image.

Without one of these, or when Apple or a check says no, it fails and leaves no image. The last check is what a Mac asks of a file that was downloaded: both must be "Notarized Developer ID".

It also fails when a file of the app says in which folder it was made: that has the name of the person, and anybody can read it. Rust writes such paths, so the build replaces them.

`pnpm app:dmg --local` asks for none of them and makes `WhatsNext-local.dmg`, only to try it on the Mac that made it: another one refuses to open the app.

## What it asks of macOS

The hardened runtime, which notarization requires, takes away what is not listed. Add nothing here without a proof that the app fails without it.

| Program     | Entitlement                             | Why                                                                                   |
| ----------- | --------------------------------------- | ------------------------------------------------------------------------------------- |
| The app     | `com.apple.security.device.audio-input` | The voice messages. Without it macOS gives no microphone, and does not ask the person |
| The Node.js | `com.apple.security.cs.allow-jit`       | V8 makes machine code. Without it Node.js ends as it starts                           |

**Node.js is signed again, with the certificate of the app.** Its official signature is valid, but asks for six entitlements, and one of them, `get-task-allow`, lets other programs debug it: Apple does not notarize that. The file is compared with its fixed SHA-256 before, so only the signature changes.

**The native file of calls is signed too**, `runtime/calls/node_datachannel.node`, before the Node.js that loads it. The hardened runtime loads only a library with the same certificate as the program, and Apple notarizes only what is signed. So Node.js needs no new entitlement, and must not get `com.apple.security.cs.disable-library-validation`, which would let it load a library of anybody. Apple does not see whether macOS would load it, so the command loads it with that Node.js before it asks for the notarization, and `e2e/app-bundle.ts` does it again with the finished app.

With `--local` there is no certificate to compare, so there the Node.js alone is not hardened.

## The name

The app is `WhatsNext.app`, and macOS says WhatsNext everywhere (owner, 2026-12-30). **Neither the name nor the identifier may ever change**: an update would not find the app, and the identifier, `com.gabrielmalonso.whatscli-desktop`, is also the folder of its data. The program inside is still `whatscli-desktop`.

## Opened from the image

The app does not run from there. It says "Arraste o WhatsNext para Aplicativos" and ends, before it reads or writes anything (`src-tauri/src/place.rs`): the Node.js of an account that goes on would leave with the image. The same goes for the copy with a random path from which macOS runs a downloaded app that was not moved by Finder. Both are on a volume that cannot be written, and that is what the app looks at, so another disk that the person chose is fine.

## How it looks

`src-tauri/dmg` has the picture behind the icons, at twice its size, and `DS_Store`, the file in which Finder keeps the size of the window and the place of each icon. It is always the same, so making the image opens no window. To change it, use [dmgbuild](https://pypi.org/project/dmgbuild/) 1.6.5 once, with an empty `WhatsNext.app` and these settings, and take `.DS_Store` out of the image that it makes:

```python
files = ["WhatsNext.app"]
symlinks = {"Aplicativos": "/Applications"}
background = "background.png"
window_rect = ((200, 120), (560, 340))
icon_size = 112
text_size = 13
icon_locations = {"WhatsNext.app": (150, 150), "Aplicativos": (410, 150)}
```

Then leave `pBBk` out of it, with the `ds_store` that comes with dmgbuild: it knows only the volume that it was made on, and with it Finder shows no picture in any other. Without it Finder goes by the path.

```python
from ds_store import DSStore
with DSStore.open(".DS_Store", "r") as old, DSStore.open("DS_Store", "w+") as new:
    for entry in old:
        if entry.code != b"pBBk":
            new.insert(entry)
```

The name of the volume and those of the files are in it: with others, the picture does not show.

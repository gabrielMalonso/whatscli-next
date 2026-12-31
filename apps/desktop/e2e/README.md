# End-to-end tests

They open the built app on a virtual screen, over the [fictional server](../crates/fictional-server), and use it as a person does: click, type, scroll and resize. Keep them few, each one a whole path. One earns its place when a break would do harm and no unit test can see it:

- what reaches a runtime: once, from the right account, to the right person, and never by surprise;
- what the person wrote or was reading: no draft is lost, and the messages being read do not move;
- the keyboard, the smallest window, and what WebKit alone does with audio, video, files and focus.

Colors, animations, the place of a part to the pixel and the order of small things are not tested here, unless something would be covered or out of reach: they change with taste, and the owner sees them. A rule that can be told apart from the screen goes in a unit test. Before a new scenario, look for one that already takes that path.

```sh
pnpm e2e:build           # the app and the fictional server, after each change to either
pnpm e2e                 # all of them
pnpm e2e send.test.ts    # one file
pnpm e2e:ci              # as CI runs them
pnpm e2e:ci --times 8 files.test.ts   # and many times, to find what is unstable
```

`pnpm e2e:ci` gives the tests four processors, three files at a time and the time zone of CI, and at the end counts the times each one failed. `--hour 0,9,18` makes it that hour for the app, one for each time: the invented messages are from the last hours, so what is "Hoje" changes. When a test fails in CI, run it so before you change it, and again after.

Only Linux has a WebDriver for the app. It needs `WebKitWebDriver` (`webkit2gtk-driver` on Debian and Ubuntu, or its path in `WEBKIT_WEBDRIVER`) and `Xvfb`. The app brings its own letters, so what fits, and which rows are drawn, is the same on every machine; only code and other alphabets are drawn with the fonts of the system. The tests of audio and video need GStreamer's `base` and `good` plugins, which play them without a sound. Those do not decode H.264, and the tests turn off what does, so no MP4 plays: a test that plays a video uses the WebM one, of the video message. In CI they run after the app is built, with that same build, three files at a time. Only the link step of that build is lighter than the one people use, because it takes a minute less.

## The app with its runtime inside

`app-bundle.ts` opens what `pnpm app:bundle` makes, with an empty `PATH` and an empty home, and there the real runtime turns on, answers and stops, over an invented account. It also gives the app the database of a runtime of 2026-12-08, [`support/old-database.sql`](support/old-database.sql), the oldest one that can be opened: its chats must be there, and it must become one of this version. When a change to the schema needs more than a new table or index, add one of the version before it. On macOS it also opens the app from a disk image, where it must only say to move it. [`pnpm app:release`](../docs/releasing.md) runs it over the signed app. It is not one of `pnpm e2e`, because it needs the dependencies of the CLI and a Node.js of 55 MB. CI runs it on a machine of its own on Linux, and on macOS after a merge.

The app starts that runtime as always, so it would reach for WhatsApp: run it without a network. On macOS the test does that by itself. On Linux it refuses to run with one:

```sh
pnpm app:build && pnpm app:bundle
sudo unshare --net sh -c 'ip link set lo up && exec sudo -u "$1" env PATH="$2" pnpm e2e:bundle' sh "$USER" "$PATH"
```

## Rules

- **Only invented data.** Each test has its own server, app, screen and home directory, inside a temporary directory. Nothing of the person's is read.
- **Never the real Groq.** Before a test keeps an invented key, `Groq.pretend` of `support/groq.ts` takes the place of the command that sends an audio.
- **No action by surprise.** Between the app and the server, `support/account.ts` writes down every command. A command that does not only read fails the test, unless the test announces it. Only the mark of a chat that the app reads because it is on screen needs no announcement: `support/visits.ts` tells it from the others, and `account.seen` has it, apart from `account.actions`. A mark of another chat or account, or a second one for the same message, still fails.
- **No fixed waits.** `until` waits for a condition, and `page.find`, `page.see` and `page.click` use it. To prove that something did not happen, wait first for something that comes later.
- **The mouse waits, the keys do not.** What the pointer goes to must be on screen, uncovered and still for two frames, as for a person. After the wheel or another size of the window, the page hears of it only with the next frame, so these wait for it. A key waits for nothing: the app must be ready for a Tab right after an arrow, and a wait would hide that it is not. Before you add a wait to a test, ask whether the app should have been ready.
- **The list draws only the rows near the screen.** `findChat` scrolls to a chat, and `openChat` uses it. A chat that was answered goes below those that wait, so look for it again with `findChat`, not with `page.find`.
- **By role and name**, as a screen reader finds things. An element that cannot be found so needs a name in the app.
- **An unstable test shows.** A failure is tried once more from the start. If it then passes, the run says "Instável", in CI also in its summary. The screen and the log of each failure are in `.tmp/e2e`, and in the `desktop-e2e-1` to `desktop-e2e-8` artifacts of CI.
- **Each scenario stands alone.** CI spreads the scenarios of each file over eight machines, and says `on another machine` for those that a machine leaves out. `WHATSCLI_E2E_PART=2/8 pnpm e2e` runs what the second one runs.

## Add one

```ts
scenario(
  'a reaction leaves once',
  async (world) => {
    const [account] = world.accounts;
    await account.receive('Clube', 'Quem vem?'); // before the app opens, or after
    const page = await world.open();
    await openChat(page, 'Clube do Balão');
    // … what the person does …
    assert.equal(account.actions.length, 1);
  },
  { actions: ['react'] }, // the only actions it may send
);
```

`send.test.ts` is the example for actions. An account can also:

- `order('refuse')`, `order('uncertain')` and the others that `pnpm fictional` lists: how the runtime takes the next actions, and `refuse` also refuses to say who is in a group;
- `loseAnswerTo('send')`: the runtime does it, and the app never hears;
- `holdAnswersTo('send')`: the app hears only when the test calls the function that this returns, or only the first bytes of a file until then;
- `down()` and `up()`: the runtime goes away and comes back.

`world.pressClose()` is the close button of the window. `world.saved` has what is in the folder of the downloads, which is of the test. `world.answerSave('Enter')` accepts the same folder in the system's save dialog, which opens only when the settings ask for the place. `account.fileIs(book(3))` gives every file that is brought the bytes of an invented PDF, from `support/pdf.ts`. `world.film(box, …)` looks at the pixels of a part of the window again and again, with the time of each look, for what only the screen knows, such as which frame of a sticker is drawn.

`account.commands` has everything the app asked for, in order, such as the downloads of a photo. A `download` that asks the phone for the file counts as an action. A new command that only reads goes in the list of `support/account.ts`.

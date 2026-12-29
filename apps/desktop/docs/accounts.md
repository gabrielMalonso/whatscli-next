# The accounts file

The app reads `accounts.json` once, when it opens. It is in the app's data directory:

- macOS: `~/Library/Application Support/com.gabrielmalonso.whatscli-desktop/`
- Linux: `~/.local/share/com.gabrielmalonso.whatscli-desktop/`

`WHATSCLI_DESKTOP_SETTINGS=/path/to/file` names another file. The app never writes it.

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
| `notifications` | What a notification says: `text`, `name` or `off` ([notifications](notifications.md)). Any other value counts as `name`         |

There is no field for a password or key: any unknown field is refused, and then no account opens. A version of the app from before `notifications` refuses that one too: to go back to it, remove the line.

## What the app does with it

- **Another machine**: it runs the system's `ssh` with your own configuration, without prompts, and forwards only that account's control socket into a private temporary directory. With `account`, it first asks the host for its state directory. It reconnects after a drop. The tunnel ends with the app, even if the app crashes or is killed. Any `LocalForward` in your configuration for that host is opened too, so two accounts on such a host conflict: use a `Host` entry without it.
- **The number**: before anything else, and again after every reconnection, the app asks the runtime which account it holds. If it is not `expectAccount`, it reads nothing from it. Every later request also names the expected account, so the runtime itself refuses a mismatch.
- **Reads only**: `status`, `chats`, `chat`, `contact`, `group`, `messages`, `events`, `search`, `pinned-messages`, `starred` and `request`. Any other command is refused before a socket is opened.

## When an account does not connect

The app tells these cases apart, and shows a command for you to run. It never runs it.

| Case                                        | How it knows                                                                                      |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| SSH failed                                  | `ssh` ended; its last line is shown                                                               |
| No CLI account at that path (this computer) | The directory does not exist                                                                      |
| Runtime stopped (this computer)             | The directory exists, and nothing listens on its socket                                           |
| No account, or runtime stopped (over SSH)   | SSH reports both the same way, so the app says it cannot tell, with a command that can            |
| No number paired                            | The runtime answers without a linked account                                                      |
| Runtime too old                             | It ignores an option the app needs. With no chat stored this cannot be seen, and the app connects |
| Another number                              | The runtime holds an account that is not `expectAccount`                                          |

# Running under systemd

`start --foreground` runs the daemon in-process (one service per data directory). Accepts `--offline` and `--allow-jid`.

```sh
node dist/src/cli.js --account example start --foreground
```

- **Readiness**: writes nothing to stdout while running; logs JSON lifecycle lines to stderr (never `daemon.log`). Ready when stderr emits `"event":"ready"`.
- **Shutdown**: `SIGTERM`/`SIGINT`/`stop` run ordered cleanup (SDK + SQLite + lock) and write one final JSON line to stdout.
- **Exit codes** (`--foreground` only):

| Code | Meaning                                                               | Restart?      |
| ---- | --------------------------------------------------------------------- | ------------- |
| `0`  | Orderly stop (`SIGTERM`, `SIGINT`, `stop`).                           | No            |
| `1`  | Unclassified startup/cleanup error or crash.                          | Yes (backoff) |
| `64` | Invalid CLI options/config or socket path > 100 bytes.                | No (fix unit) |
| `69` | Another runtime holds this directory lock/socket.                     | No            |
| `77` | Unsafe permissions/ownership, foreign socket file, or unsupported OS. | No            |

`intervention-required` keeps the service running; check `status` and journal logs.

## systemd user unit

```ini
# ~/.config/systemd/user/whatscli-example.service
[Unit]
Description=whatscli-next runtime (example)
StartLimitIntervalSec=10min
StartLimitBurst=5

[Service]
Type=exec
UMask=0077
ExecStart=/usr/bin/node /opt/whatscli-next/dist/src/cli.js --account example start --foreground
ExecStartPost=/bin/sh -c 'until /usr/bin/node /opt/whatscli-next/dist/src/cli.js --account example status | grep -q "pid.:$MAINPID[,}]"; do sleep 0.2; done'
TimeoutStartSec=30
KillMode=mixed
TimeoutStopSec=30
Restart=on-failure
RestartSec=5
RestartSteps=5
RestartMaxDelaySec=5min
RestartPreventExitStatus=64 69 77

[Install]
WantedBy=default.target
```

- Always manage with `systemctl --user start|stop|restart` — never run plain `start` on a unit-managed account (it would detach outside systemd and cause exit `69`).
- Upgrade: follow [builds and upgrades](release.md), run `systemctl --user restart`, and verify `status.data.build.fingerprint`.

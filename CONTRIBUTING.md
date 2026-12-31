# Contributing

Keep contributions focused on a small, single-account WhatsApp CLI for agents. Organization policies, approved-contact lists, scheduling, customer records, and downstream integrations belong in consumer repositories.

## Setup and checks

Use **Node.js 24.18+ (24.x)** and **pnpm 10.24.0**:

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm build
node dist/src/cli.js help
```

Read the [architecture overview](docs/internals/overview.md) and [repository instructions](AGENTS.md) before changing runtime behavior.

Before submitting a change, run `pnpm verify`. It compares the branch with `origin/main` and runs every check that the changes can break, in the CLI and in both apps, then prints the output of the ones that failed. `pnpm verify --all` runs everything, and `pnpm verify lint knip` only those steps.

If several projects share one busy machine, you can make an executable `~/.config/whatscli-dev/queue`. `pnpm verify`, the whole `pnpm test`, and `pnpm verify` and `pnpm app:build` in `apps/desktop` then run as `queue verify COMMAND...`, and its `pnpm e2e` as `queue e2e COMMAND...`, so it decides when each one starts; without the file, and in CI, they run at once.

`pnpm test` builds the project before running the offline suite. It gives the tests a private temporary directory and removes it at the end, also when a test fails. To run one file the same way, use `pnpm test dist/test/<name>.test.js`; a direct `node --test` leaves its fixtures in the system temporary directory and lacks the private umask that some tests need. Use `pnpm format` for mechanical formatting, and review those changes separately from behavior changes.

The [CI workflow](.github/workflows/ci.yml) runs these checks without an account or secrets. The tests run apart from the others, a quarter of their files on each of four machines, and after a merge the test of the [bundle](docs/operations/release.md#the-bundle) also runs on macOS. A separate package check runs `pnpm sdk:verify` against our pinned compiled SDK release. SDK source maintenance, tests and releases belong to [gabrielMalonso/Baileys](https://github.com/gabrielMalonso/Baileys); see the [dependency guide](docs/internals/baileys.md).

The terminal interface in [`apps/tui`](apps/tui/AGENTS.md) has its own package, checks and CI job. It compiles modules of `src/`, so its job also runs when those change.

The desktop app in [`apps/desktop`](apps/desktop/AGENTS.md) also has its own package and checks (`pnpm verify` there), and its own [workflow](.github/workflows/desktop.yml), which CI calls only when the app changes. It builds on Linux there, and on macOS after a merge, so `All checks` never waits for macOS. On Linux it also [uses the built app from end to end](apps/desktop/e2e/README.md). Both systems put the runtime and Node.js inside the app, and use it so. The `All checks` job passes when every job that a change needed has passed.

### What the checks look for

| Check                | Fails when                                                                                                                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lint`               | ESLint finds a problem, such as a promise that nobody awaits, a state that a `switch` forgot, a `TODO` instead of an issue, an exception without a reason, or a test that does not run                                                      |
| `knip`               | a file, export or dependency is unused                                                                                                                                                                                                      |
| `health`             | a test cited in [decisions](docs/decisions.md) or a documentation link does not exist; a file of `src/` is not in the [source map](docs/internals/overview.md#source-map); a module crosses a boundary or a cycle; a file is over its limit |
| `health:tokens`      | the help or a compact response grew                                                                                                                                                                                                         |
| `health:contract`    | the CLI's responses changed and the desktop app's copy did not                                                                                                                                                                              |
| `verify:build`       | `dist` has missing, stale or unexpected output                                                                                                                                                                                              |
| `sdk:verify` (`sdk`) | `package.json`, the lockfile or the installed package is not the Baileys release pinned in `baileys.json`                                                                                                                                   |

Findings that existed when a check arrived are listed in `eslint-suppressions.json` and `scripts/limits.json`. Remove an entry when you fix it (`pnpm lint --prune-suppressions`, `node scripts/health.ts lines tokens --lower`). To raise a limit, edit it by hand and say why in the PR.

`pnpm prove` shows that a fix is tested: it runs the branch's changed tests on the code of the merge base, where at least one must fail, and on the branch, where all must pass.

## Making a change

Keep each PR focused on one problem, with relevant regression tests and usage documentation. Follow existing TypeScript conventions and the pinned Baileys API. Add abstractions or dependencies only when needed.

Preserve the invariants in [AGENTS.md](AGENTS.md) and the [product decisions](docs/decisions.md). Changing a decision needs the owner's approval and an update to that file in the same PR.

Explain the problem, resulting behavior, checks run, and anything that remains unverified.

## Testing and privacy

Automated tests use fictional fixtures and injected I/O. They must never contact WhatsApp. Test behavior and failure boundaries rather than duplicating implementation details.

`test/sequences.test.ts` plays random orders of messages, sends, archives, read marks and restarts, with a fixed seed. After changing the store or operations, also try others: `SEQUENCE_SEED=7 SEQUENCE_RUNS=2000 pnpm test dist/test/sequences.test.js`.

Live testing requires a separately agreed account and exact conversations. Offline checks do not establish phone effects or complete remote history.

Never include credentials, databases, logs, pairing images, private messages, or account identifiers in commits or bug reports. Do not start a second runtime against active state, delete sessions, or kill unfamiliar processes to make tests pass.

## Documentation

Write in English, using working commands and fictional identifiers. Keep the README short and make guides discoverable through the [documentation index](docs/README.md).

- `docs/user/`: workflows, commands, and output contracts.
- `docs/operations/`: runtime, privacy, backup, and deployment procedures.
- `docs/internals/`: current architecture and implementation constraints.

Document what helps someone use or change the project. Leave local measurements, test-session reports, and development history out of guides. State limitations without presenting individual test results as guarantees.

Update links and package inclusion when files move.

Contributions use the project's [MIT license](LICENSE).

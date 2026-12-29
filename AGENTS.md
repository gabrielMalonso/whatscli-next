# Working on whatscli-next

## Scope and invariants

- Before changing behavior, check [docs/decisions.md](docs/decisions.md). It is long: list its sections with `grep '^## '`, read "Scope", "Output contract" and the one of your subject, and search the rest for the command or field you change. Changing a decision needs the owner's approval and an update there in the same PR.
- When the CLI and WhatsApp Web disagree about a chat state, follow [docs/internals/web-parity.md](docs/internals/web-parity.md): observe, classify the difference, decide with the owner, then test offline.
- Keep this a small, generic WhatsApp CLI for agents. Organization rules, approved-contact lists, scheduling, customer records and downstream integrations belong in their own repositories.
- Use the pinned Baileys API. Do not introduce another SDK abstraction, plugin framework, elaborate drafts system or multiple-account orchestration. `apps/desktop` only shows several runtimes, as a client of each; this rule still holds for the CLI.
- One account per data directory. Only the runtime owns the WhatsApp connection and writes SQLite; CLI clients use the private Unix socket.
- Agents that operate WhatsApp use only the CLI. Open or install the terminal interface (`apps/tui`) or the desktop app (`apps/desktop`) only when the person asks for it explicitly.
- JSON goes to stdout; diagnostics go to stderr. Preserve the distinction between local, partial, unknown and independently observed state.
- Never derive a telephone number from a LID or address a recipient by display name. Keep identity provenance and ambiguity explicit.
- Persist an immutable send intent and message ID before invocation. Preserve idempotency across crashes, concurrent calls and restart. Never automatically resend an uncertain intent, except a change of archive, read/unread or chat pin, which the runtime tries again [under fixed stops](docs/decisions.md#chat-state-archive-and-read) (owner approval, 2026-12-29).
- SDK return, acceptance, delivery, read and a person's phone confirmation are separate evidence. Do not advance observed chat state optimistically.
- Never expose raw SDK messages, credential objects or embedded cryptographic material in public projections or diagnostics.

## Verification, docs, and private state

- Run `pnpm install --frozen-lockfile --ignore-scripts` when dependencies are missing. While you work, run only the tests of what you change: `pnpm test dist/test/<name>.test.js` for the CLI, since a direct `node --test` leaves its folders in `/tmp` (42 from one file). Before a PR, run `pnpm verify` once: it runs every check that the branch can break, in the CLI and both apps, and prints only failures. Repeat one step with `pnpm verify STEP`. Use `pnpm format` for mechanical formatting; keep formatting separate from behavioral changes.
- A bug fix needs a test that fails without it. Run `pnpm prove` and put its result in the PR.
- Known debt is listed in `eslint-suppressions.json` and `scripts/limits.json`. Those lists only shrink: fix new findings instead of adding them. When a rule is wrong for one line, turn it off there, with its name and the reason. See [checks](CONTRIBUTING.md#what-the-checks-look-for).
- Update `docs/user/output.md`, `docs/user/agents.md`, and affected `docs/operations/*` or `docs/internals/*` guides in the same PR whenever CLI flags, env vars, compact output shapes, or architecture change.
- Automated tests must use fictional fixtures and injected I/O. They must not depend on real WhatsApp.
- Keep credentials, private databases, messages, logs, and pairing images out of source directories and commits. `.private/`, `.tmp/`, `node_modules/`, and `dist/` remain local and ignored.
- Never connect a second runtime to an active session directory. Preserve unfamiliar files and work; do not kill processes or delete sessions as recovery shortcuts.
- A live account/session already used by another task is not an offline test fixture. Default to offline verification.

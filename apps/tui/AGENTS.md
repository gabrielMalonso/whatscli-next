# Working on the terminal interface

- It is for people. An agent that operates WhatsApp uses the CLI, and opens or installs this only when the person asks for it explicitly.
- The [root instructions](../../AGENTS.md) and the terminal interface entry in the [decisions](../../docs/decisions.md) apply here.
- It imports the CLI's modules straight from `../../src`. Do not copy them, and do not change them, the runtime or the protocol for this interface alone. It never writes SQLite and never starts or stops a runtime.
- TypeScript, ESLint, Prettier and Baileys come from the root install, so there is one version of each. Only what the interface alone needs goes in this `package.json`.
- Check with `pnpm lint`, `pnpm format:check`, `pnpm check` and `pnpm test` in this folder. Look at screens with `pnpm demo`, which is offline. Never test against a real account.
- Update [README.md](README.md) in the same PR as a change in behavior.

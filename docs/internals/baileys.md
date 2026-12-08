# Owned Baileys dependency

SDK source, patches, tests, and compiled releases live in [gabrielMalonso/Baileys](https://github.com/gabrielMalonso/Baileys). `baileys.json` pins the exact source commit, release URL, and SHA-512 integrity; `package.json` and `pnpm-lock.yaml` pin the compiled tarball.

## Verify or update

```sh
pnpm install --frozen-lockfile --ignore-scripts
pnpm sdk:verify   # offline check of URL, lockfile resolution, and fork provenance
```

To pull the latest validated release manually:

```sh
pnpm sdk:update
pnpm install --frozen-lockfile --ignore-scripts
pnpm sdk:verify && pnpm lint && pnpm format:check && pnpm check && pnpm test && pnpm verify:build
```

`update-baileys.yml` automates this check against compiled releases in `gabrielMalonso/Baileys` (ordered by SDK `main` history, never downgrading).

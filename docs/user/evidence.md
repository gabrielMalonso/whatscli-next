# Understanding command results

Responses describe local observations (`source: "local"`, `coverage: "partial"`, `appState: "unknown"`). Command success never proves remote delivery or phone state.

## Evidence levels

| Evidence                   | What it establishes                                                   |
| -------------------------- | --------------------------------------------------------------------- |
| `ok: true`                 | Command processed (not delivery).                                     |
| `attempt: "sdk-returned"`  | Baileys returned the expected message.                                |
| `attempt: "uncertain"`     | Intent committed; completion unknown (`errorObserved` may be `true`). |
| `acceptance: "server-ack"` | Matching server acceptance observed.                                  |
| `delivery: "delivered"`    | Matching delivery receipt observed.                                   |
| `read: "read"`             | Matching read receipt observed.                                       |

Missing receipts stay `"unknown"`. In groups, one participant's receipt does not establish everyone's outcome. Phone confirmation is always independent evidence.

## Durable keys and replay

Every mutating command requires `--key`. The runtime commits the immutable intent (and generated `messageId` for sends) to SQLite **before** calling Baileys:

- **Exact-key replay** returns the stored record (pending, uncertain, or completed) without another SDK call — including concurrently, offline, and after restart.
- **Changed arguments** (kind, recipient, content, quote, or guard) with an existing key fail with `KEY_CONFLICT`.
- Requests retain their original identities, routes, and file manifests; later PN/LID mappings or file edits never rewrite them.

## Timeouts and failures

```sh
node dist/src/cli.js --output full request --key ORIGINAL_KEY
```

- A timeout or socket disconnect **does not cancel** runtime work.
- `request` returning `data: null` means no intent was committed yet, not that an in-flight call cannot still commit.
- **Never create a new key to retry an uncertain action** — inspect the original key instead.
- If recording an SDK outcome fails, the transaction rolls back while keeping the committed intent and any independent receipts.
- The SDK's outgoing retry-content cache is disabled so Baileys cannot silently resend an uncertain message (incoming decryption retries remain enabled).

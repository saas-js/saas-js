---
'drizzle-secrets': minor
---

Add scoped keys, such as a key per workspace, with the new `drizzle-secrets/context` entry.

- `createKeyContext({ load })` loads a scope's keys on demand (for example a data key unwrapped by a KMS) and caches them, with a TTL and a size limit.
- `run(scopeId, fn)` makes a scope's keys active for a request or job. Columns and `keyContext.secrets` use them, including in async work started by `fn`.
- `forScope(scopeId)` returns a `Secrets` bound to one scope, for calling `encrypt`/`decrypt` yourself where no scope is active.
- Key IDs are `<scopeId>.<version>`. Encrypting with no active scope throws, and decrypting another scope's value throws.
- Values are bound to their scope ID with AAD by default (`aad: false` turns this off).
- `fallbackKeys` keeps existing values readable. `rotate()` inside a scope moves them to the scope key.
- `createDrizzleSecret` accepts a key context.

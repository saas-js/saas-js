# drizzle-secrets

## 0.5.0

### Minor Changes

- f4a3aa1: Add the `'plaintext'` read mode. Values are encrypted at rest and read back as the decrypted string, for columns that a library reads and writes itself, such as Better Auth's OAuth tokens:

  ```ts
  accessToken: secret('access_token', { mode: 'plaintext' }),
  refreshToken: secret('refresh_token', { mode: 'plaintext' }),
  idToken: secret('id_token', { mode: 'plaintext' }),
  ```

## 0.4.0

### Minor Changes

- 5688ee2: Add opt-in AAD (additional authenticated data) to bind a ciphertext to a value such as a workspace ID. Decrypting with a different or missing AAD fails.

  Set it with `createSecrets({ ..., aad })` or per call with `encrypt(value, { aad })` and `decrypt(value, { aad })`. AAD isn't stored, so the ciphertext format doesn't change. `rotate(value, { from, to })` re-encrypts existing values with a new AAD.

- 5688ee2: `SecretsConfig.keys` can be a function that resolves a key by its ID, and `currentKeyId` can be a function, for keys loaded at runtime. Keys can be 32-byte Buffers as well as base64 strings.

  Key IDs containing `# drizzle-secrets now throw when the `Secrets` instance is created. They produced values that could not be decrypted.

- 5688ee2: Add `drizzle-secrets/pg` for Postgres, matching `drizzle-secrets/sqlite`.

  `drizzle-secrets/drizzle` is deprecated. It still works and is the same module, but will be removed in a future major version.

- 5688ee2: Add scoped keys, such as a key per workspace, with the new `drizzle-secrets/context` entry.
  - `createKeyContext({ load })` loads a scope's keys on demand (for example a data key unwrapped by a KMS) and caches them, with a TTL and a size limit.
  - `run(scopeId, fn)` makes a scope's keys active for a request or job. Columns and `keyContext.secrets` use them, including in async work started by `fn`.
  - `forScope(scopeId)` returns a `Secrets` bound to one scope, for calling `encrypt`/`decrypt` yourself where no scope is active.
  - Key IDs are `<scopeId>.<version>`. Encrypting with no active scope throws, and decrypting another scope's value throws.
  - Values are bound to their scope ID with AAD by default (`aad: false` turns this off).
  - `fallbackKeys` keeps existing values readable. `rotate()` inside a scope moves them to the scope key.
  - `createDrizzleSecret` accepts a key context.

## 0.3.0

### Minor Changes

- d9f0a14: SQLite support. Import `createDrizzleSecret` from `drizzle-secrets/sqlite` to add encrypted columns to `sqliteTable`s (libSQL/Turso, better-sqlite3, `bun:sqlite`, `node:sqlite`, D1). It has the same read modes, masking and key rotation as the Postgres column, and writes the same ciphertext format, so values move between dialects unchanged.

## 0.2.0

### Minor Changes

- 4ae671b: Configurable masking, and short secrets are no longer partially revealed.
  - **Breaking default:** values shorter than 12 characters are now fully
    masked (`••••`). Previously anything over 4 characters showed its last 4,
    so a 5-character PIN like `12345` read as `••••2345`.
  - New `mask` option on `createDrizzleSecret(key, { mask })` (default for every
    column) and on `secret(name, { mask })` (per column), also accepted by
    `new SecretValue(value, mask)`. Pass `{ visible, minLength, placeholder }`
    or a function `(plaintext) => string`.
  - `mask`, `DEFAULT_MASK`, `Mask` and `MaskOptions` are exported from
    `drizzle-secrets`.

## 0.1.0

### Minor Changes

- Initial release: encrypted columns for Drizzle ORM.
  - `createDrizzleSecret(key)` returns a `secret(name, { mode })` column builder
    that encrypts with AES-256-GCM on write. Reads are masked (`••••1234`) by
    default, or return a `SecretValue` (`mode: 'decrypt'`) that stays masked in
    logs, JSON, and template strings until you call `expose()`, or the raw
    ciphertext (`mode: 'encrypted'`).
  - Multiple keys with a `currentKeyId`: every ciphertext records its key ID, so
    old keys keep decrypting and `needsRotation()` / `rotate()` re-encrypt rows
    with the current key.
  - Plaintext values already in the table are still readable, so existing
    columns can switch over incrementally.
  - `drizzle-secrets` CLI: `generate-key`, `encrypt`, and `decrypt`.

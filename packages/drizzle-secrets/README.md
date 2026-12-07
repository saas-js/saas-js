# drizzle-secrets

Encrypted columns for [Drizzle ORM](https://orm.drizzle.team), with masked
reads by default.

Values are encrypted with AES-256-GCM on write. When you read them back you
get `••••1234` by default, so a stray `console.log(row)` or
`Response.json(row)` doesn't leak the plaintext.

- 🔐 AES-256-GCM, with a fresh IV for every write
- 🙈 Masked reads by default, with configurable masking
- 🧯 `SecretValue` stays masked in `JSON.stringify`, `console.log`, and
  template strings. Only `expose()` returns the plaintext.
- 🔁 Key IDs stored in every ciphertext, for zero-downtime key rotation
- 🏢 Per-workspace keys (KMS-friendly), scoped to each request
- 🔗 Opt-in AAD to bind values to a workspace
- 🤝 Works with Better Auth, to encrypt its OAuth tokens
- 🧩 Reads existing plaintext rows, so you can adopt it incrementally
- 🛠️ CLI to generate keys and encrypt or decrypt values

## Install

```bash
npm install drizzle-secrets
npx drizzle-secrets generate-key # → ENCRYPTION_KEY
```

## Usage

```ts
import { pgTable, text } from 'drizzle-orm/pg-core'
import { createDrizzleSecret, expose } from 'drizzle-secrets/pg'

const secret = createDrizzleSecret(process.env.ENCRYPTION_KEY!)

export const integrations = pgTable('integrations', {
  id: text('id').primaryKey(),
  apiKey: secret('api_key'), // reads as '••••1234'
  refreshToken: secret('refresh_token', { mode: 'decrypt' }), // SecretValue
})

const [row] = await db.select().from(integrations)

row.apiKey // '••••1234'
const token = expose(row.refreshToken) // plaintext
```

### Read modes

| Mode                 | Read returns            |
| -------------------- | ----------------------- |
| `'masked'` (default) | `'••••1234'`            |
| `'decrypt'`          | `SecretValue(••••1234)` |
| `'encrypted'`        | `'enc$v1$...'`          |
| `'plaintext'`        | `'sk-live-abcdef1234'`  |

`'plaintext'` is for columns that a library reads and writes itself, such as
[Better Auth](#better-auth)'s OAuth tokens. Values are still encrypted at
rest, but reads aren't masked.

### Masking

Values of 12+ characters show their last 4 (`••••1234`); shorter values
such as PINs are fully masked (`••••`). Configure it for every column, per
column, or with your own function:

```ts
const secret = createDrizzleSecret(process.env.ENCRYPTION_KEY!, {
  mask: { visible: 4, minLength: 12, placeholder: '••••' }, // defaults
})

pgTable('accounts', {
  pin: secret('pin', { mask: { visible: 0 } }), // never reveal anything
  card: secret('card', { mask: { minLength: 8, placeholder: '**** ' } }),
  webhook: secret('webhook', { mask: (v) => `whsec_…${v.slice(-2)}` }),
})
```

> Don't write a masked read back to the database. Saving `'••••1234'`
> encrypts the mask in place of the real secret.

### Key rotation

```ts
const secret = createDrizzleSecret({
  keys: {
    v1: process.env.ENCRYPTION_KEY_V1!,
    v2: process.env.ENCRYPTION_KEY_V2!,
  },
  currentKeyId: 'v2',
})

if (secret.secrets.needsRotation(ciphertext)) {
  ciphertext = secret.secrets.rotate(ciphertext)
}
```

### Better Auth

Encrypt the OAuth tokens Better Auth stores by making the token columns of the
`account` table secret columns in `'plaintext'` mode. Better Auth reads and
refreshes them as usual, and the database only ever holds ciphertext.

```ts
const secret = createDrizzleSecret(process.env.ENCRYPTION_KEY!)

export const account = pgTable('account', {
  // ...the other Better Auth columns
  accessToken: secret('access_token', { mode: 'plaintext' }),
  refreshToken: secret('refresh_token', { mode: 'plaintext' }),
  idToken: secret('id_token', { mode: 'plaintext' }),
})
```

Use `'plaintext'`, not the default `'masked'`: Better Auth needs the real
tokens to refresh them, and writes back what it reads. Use a single key or a
key map, not a key context: sign-in happens outside any workspace scope.

### Scoped keys (per workspace)

Give each scope, such as a workspace, its own keys with
`drizzle-secrets/context`. Keys are loaded on demand (for example a data key
unwrapped by a KMS) and cached in memory.

```ts
import { createKeyContext } from 'drizzle-secrets/context'
import { createDrizzleSecret } from 'drizzle-secrets/pg'

export const keyContext = createKeyContext({
  load: async (workspaceId) => {
    const ws = await getWorkspace(workspaceId)
    return { keys: { v1: await kmsDecrypt(ws.wrappedKey) }, current: 'v1' }
  },
})

const secret = createDrizzleSecret(keyContext)
```

#### In requests: `run()`

Activate the scope in middleware. Everything inside `next()`, including async
work, uses that workspace's keys. Columns need nothing else:

```ts
app.use((c, next) => keyContext.run(c.get('workspaceId'), next))

// inside a handler
await db.insert(integrations).values({ apiKey: 'sk-live-…' }) // workspace key
const [row] = await db.select().from(integrations) // decrypted with it
keyContext.secrets.encrypt('…') // manual encryption, same scope
```

Jobs that query the database for a workspace use `run()` too:

```ts
for (const ws of workspaces) {
  await keyContext.run(ws.id, () => syncIntegrations(ws.id))
}
```

#### Outside a scope: `forScope()`

`forScope()` returns a `Secrets` bound to one workspace, for calling
`encrypt`/`decrypt` yourself where no scope is active, such as a script. It
doesn't affect columns; for database reads and writes, use `run()`.

```ts
const secrets = await keyContext.forScope(ws.id)
const token = secrets.decrypt(ciphertext)
```

#### Behaviour

- Key IDs are `<scopeId>.<version>`, such as `ws_123.v1`.
- Encrypting with no active scope throws; it never falls back to a shared key.
- Decrypting another scope's value throws:
  `Value belongs to scope "ws_a", but the active scope is "ws_b"`.
- Values are bound to their scope ID with AAD, so they stay separate even if
  two scopes share a key. Turn it off with `aad: false`.
- Loads are cached (`cache: { ttl: 300_000, max: 1000 }` by default, or
  `cache: false`). Concurrent loads of one scope share a single `load` call, and
  failed loads aren't cached.
- Rotate a workspace's key by adding `v2`, making it `current`, calling
  `keyContext.invalidate(ws.id)`, and `rotate()`-ing its values inside `run()`.
  Delete a workspace's keys to make its values unreadable.

#### Adopting scoped keys

Pass your existing key as `fallbackKeys` to keep reading values written
before. Fallback keys are only used to decrypt. `rotate()` inside a scope
re-encrypts a value with the scope key and adds AAD:

```ts
const keyContext = createKeyContext({
  load,
  fallbackKeys: { default: process.env.ENCRYPTION_KEY! },
})

await keyContext.run(ws.id, () => keyContext.secrets.rotate(value))
```

### AAD

`aad` (additional authenticated data) is opt-in for `createSecrets`. It binds a
ciphertext to a value such as a workspace ID: decrypting with a different or
missing AAD fails. AAD isn't stored, so the ciphertext format doesn't change.

```ts
const secrets = createSecrets({ keys, currentKeyId: 'v1', aad: workspace.id })
// or per call
secrets.encrypt('sk-abc123', { aad: workspace.id })
secrets.decrypt(encrypted, { aad: workspace.id })
```

Values encrypted without AAD only decrypt without it. Re-encrypt them when you
turn it on:

```ts
secrets.rotate(value, { from: undefined, to: workspace.id })
```

### Without Drizzle

```ts
import { createSecrets } from 'drizzle-secrets'

const secrets = createSecrets(process.env.ENCRYPTION_KEY!)
const encrypted = secrets.encrypt('sk-abc123')
secrets.decrypt(encrypted) // 'sk-abc123'
```

### SQLite

For SQLite (libSQL/Turso, better-sqlite3, `bun:sqlite`, `node:sqlite`, D1), import from `drizzle-secrets/sqlite`. The API and the ciphertext format are the same as for Postgres.

```ts
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { createDrizzleSecret, expose } from 'drizzle-secrets/sqlite'

const secret = createDrizzleSecret(process.env.ENCRYPTION_KEY!)

export const integrations = sqliteTable('integrations', {
  id: text('id').primaryKey(),
  apiKey: secret('api_key'),
  refreshToken: secret('refresh_token', { mode: 'decrypt' }),
})
```

Columns are stored as `text` on both dialects: `drizzle-secrets/pg` for Postgres (`drizzle-orm/pg-core`), `drizzle-secrets/sqlite` for SQLite (`drizzle-orm/sqlite-core`).

> `drizzle-secrets/drizzle` is deprecated. It still works and is the same as
> `drizzle-secrets/pg`, but will be removed in a future major version.

## Documentation

https://saas-js.com/packages/drizzle-secrets/docs

## License

Apache-2.0

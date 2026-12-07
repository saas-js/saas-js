import { customType } from 'drizzle-orm/sqlite-core'

import {
  type DrizzleSecretOptions,
  type SecretColumnOptions,
  type SecretMode,
  type SecretsInput,
  type SecretsSource,
  resolveSecrets,
  secretColumnParams,
} from './column'
import { SecretValue, expose, mask } from './secret-value'
import type { Mask, MaskOptions } from './secret-value'
import type { Secrets, SecretsConfig } from './secrets'

export type { DrizzleSecretOptions, SecretColumnOptions, SecretMode }

export type SqliteSecretColumn = {
  /**
   * Creates a SQLite column that transparently encrypts on write.
   * Works with every SQLite driver Drizzle supports (libSQL/Turso,
   * better-sqlite3, bun:sqlite, node:sqlite, D1, …). The read behavior
   * depends on `mode`:
   *
   * - `'masked'` (default) — returns `••••` + last 4 characters (values of
   *   12+ characters; shorter ones are fully masked). See `mask`.
   * - `'decrypt'` — returns a `SecretValue` wrapper (use `expose()` to get the raw value)
   * - `'encrypted'` — returns the raw ciphertext as stored in the DB
   * - `'plaintext'` — returns the decrypted string, for columns a library
   *   reads itself (e.g. Better Auth's OAuth tokens). Not masked.
   *
   * @example
   * ```ts
   * export const integrations = sqliteTable('integrations', {
   *   accessToken: secret('access_token'),
   *   refreshToken: secret('refresh_token', { mode: 'decrypt' }),
   * })
   * ```
   */
  (
    name: string,
    options?: SecretColumnOptions,
  ): ReturnType<
    ReturnType<typeof customType<{ data: string; driverData: string }>>
  >

  /** The underlying Secrets instance for manual encrypt/decrypt. */
  secrets: Secrets
}

/**
 * Creates an encrypted column factory for SQLite tables.
 * Same API and ciphertext format as `drizzle-secrets/pg` (Postgres).
 *
 * @example
 * ```ts
 * import { sqliteTable } from 'drizzle-orm/sqlite-core'
 * import { createDrizzleSecret } from 'drizzle-secrets/sqlite'
 *
 * const secret = createDrizzleSecret(process.env.ENCRYPTION_KEY!)
 *
 * export const integrations = sqliteTable('integrations', {
 *   accessToken: secret('access_token'),
 *   refreshToken: secret('refresh_token', { mode: 'decrypt' }),
 * })
 * ```
 */
export function createDrizzleSecret(
  encryptionKey: string,
  options?: DrizzleSecretOptions,
): SqliteSecretColumn
export function createDrizzleSecret(
  config: SecretsConfig,
  options?: DrizzleSecretOptions,
): SqliteSecretColumn
export function createDrizzleSecret(
  secrets: Secrets,
  options?: DrizzleSecretOptions,
): SqliteSecretColumn
/** Uses the `secrets` of a key context (`drizzle-secrets/context`). */
export function createDrizzleSecret(
  source: SecretsSource,
  options?: DrizzleSecretOptions,
): SqliteSecretColumn
export function createDrizzleSecret(
  input: SecretsInput,
  factoryOptions?: DrizzleSecretOptions,
): SqliteSecretColumn {
  const secrets = resolveSecrets(input)

  return Object.assign(
    (name: string, options?: SecretColumnOptions) =>
      customType<{ data: string; driverData: string }>(
        secretColumnParams(secrets, options, factoryOptions),
      )(name),
    { secrets },
  )
}

export { mask, SecretValue, expose }
export type { Mask, MaskOptions }

import { customType } from 'drizzle-orm/pg-core'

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

export type SecretColumn = {
  /**
   * Creates a Drizzle column that transparently encrypts on write.
   * The read behavior depends on `mode`:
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
   * export const integrations = pgTable('integrations', {
   *   accessToken: secret('access_token'),
   *   refreshToken: secret('refresh_token', { mode: 'decrypt' }),
   *   pin: secret('pin', { mask: { visible: 0 } }),
   * })
   *
   * // Reading the decrypted value:
   * import { expose } from 'drizzle-secrets'
   * const token = expose(row.refreshToken)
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
 * Creates a Drizzle-compatible encrypted column factory.
 * No global state — the Secrets instance lives inside the returned function.
 *
 * @example
 * ```ts
 * import { createDrizzleSecret } from 'drizzle-secrets/pg'
 *
 * const secret = createDrizzleSecret(process.env.ENCRYPTION_KEY!, {
 *   // optional, these are the defaults
 *   mask: { visible: 4, minLength: 12, placeholder: '••••' },
 * })
 *
 * export const integrations = pgTable('integrations', {
 *   accessToken: secret('access_token'),
 *   refreshToken: secret('refresh_token', { mode: 'decrypt' }),
 * })
 * ```
 */
export function createDrizzleSecret(
  encryptionKey: string,
  options?: DrizzleSecretOptions,
): SecretColumn
export function createDrizzleSecret(
  config: SecretsConfig,
  options?: DrizzleSecretOptions,
): SecretColumn
export function createDrizzleSecret(
  secrets: Secrets,
  options?: DrizzleSecretOptions,
): SecretColumn
/** Uses the `secrets` of a key context (`drizzle-secrets/context`). */
export function createDrizzleSecret(
  source: SecretsSource,
  options?: DrizzleSecretOptions,
): SecretColumn
export function createDrizzleSecret(
  input: SecretsInput,
  factoryOptions?: DrizzleSecretOptions,
): SecretColumn {
  const secrets = resolveSecrets(input)

  const secret: SecretColumn = Object.assign(
    (name: string, options?: SecretColumnOptions) =>
      customType<{ data: string; driverData: string }>(
        secretColumnParams(secrets, options, factoryOptions),
      )(name),
    { secrets },
  )

  return secret
}

export { mask, SecretValue, expose }
export type { Mask, MaskOptions }

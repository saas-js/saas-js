import { isEncrypted } from './crypto'
import { SecretValue, expose, mask } from './secret-value'
import type { Mask } from './secret-value'
import type { Secrets, SecretsConfig } from './secrets'
import { createSecrets } from './secrets'

/**
 * What a secret column returns on read. Values are always encrypted at rest.
 *
 * - `'masked'` (default): `'••••1234'`
 * - `'decrypt'`: a `SecretValue`, unwrapped with `expose()`
 * - `'encrypted'`: the stored ciphertext
 * - `'plaintext'`: the decrypted string. For columns that a library reads
 *   and writes itself, such as Better Auth's OAuth tokens. Nothing masks
 *   these values, so keep them out of logs and API responses yourself.
 */
export type SecretMode = 'masked' | 'decrypt' | 'encrypted' | 'plaintext'

export interface SecretColumnOptions {
  mode?: SecretMode
  /**
   * How `'masked'` reads and `SecretValue`s display this column.
   * Overrides the `mask` passed to `createDrizzleSecret`.
   */
  mask?: Mask
}

export interface DrizzleSecretOptions {
  /** Default masking for every column created by this factory. */
  mask?: Mask
}

/** Anything that carries a `Secrets` instance, such as a key context. */
export interface SecretsSource {
  secrets: Secrets
}

export type SecretsInput = string | SecretsConfig | Secrets | SecretsSource

export function resolveSecrets(input: SecretsInput): Secrets {
  if (input instanceof Object && 'encrypt' in input) return input as Secrets
  if (input instanceof Object && 'secrets' in input) return input.secrets
  return typeof input === 'string'
    ? createSecrets(input)
    : createSecrets(input as SecretsConfig)
}

function resolveFromDriver(
  secrets: Secrets,
  mode: SecretMode,
  value: string,
  maskOption: Mask | undefined,
): string | SecretValue {
  switch (mode) {
    case 'encrypted':
      return value
    case 'plaintext':
      return isEncrypted(value) ? secrets.decrypt(value) : value
    case 'decrypt': {
      const plain = isEncrypted(value) ? secrets.decrypt(value) : value
      return new SecretValue(plain, maskOption)
    }
    case 'masked':
    default: {
      const plain = isEncrypted(value) ? secrets.decrypt(value) : value
      return mask(plain, maskOption)
    }
  }
}

/**
 * The dialect-independent part of a secret column: it is stored as `text`
 * and encrypts on write. Each dialect entry point passes these to its own
 * `customType`.
 */
export function secretColumnParams(
  secrets: Secrets,
  options?: SecretColumnOptions,
  factoryOptions?: DrizzleSecretOptions,
) {
  const mode = options?.mode ?? 'masked'
  const maskOption = options?.mask ?? factoryOptions?.mask

  return {
    dataType(): string {
      return 'text'
    },
    toDriver(value: string): string {
      const raw =
        (value as unknown) instanceof SecretValue
          ? expose(value as unknown as SecretValue)
          : value
      if (isEncrypted(raw)) return raw
      return secrets.encrypt(raw)
    },
    fromDriver(value: string): string {
      return resolveFromDriver(secrets, mode, value, maskOption) as string
    },
  }
}

import * as crypto from './crypto'

/**
 * An encryption key: a base64-encoded string or a raw Buffer of 32 bytes.
 * Buffers are handy for data keys unwrapped by a KMS.
 */
export type EncryptionKey = string | Uint8Array

/**
 * Looks up the key for a key ID. Return `undefined` when the key is unknown.
 * Must be synchronous: unwrap keys (e.g. with a KMS) ahead of time and cache them.
 */
export type KeyResolver = (keyId: string) => EncryptionKey | undefined

export interface SecretsConfig {
  /**
   * Map of key IDs to base64-encoded 32-byte encryption keys.
   * Supports multiple keys for rotation — old keys can still decrypt,
   * but only the `currentKeyId` key is used for new encryptions.
   *
   * Can also be a function that resolves a key by its ID, for keys that
   * are loaded at runtime, such as per-workspace data keys.
   *
   * Key IDs are stored in every ciphertext and must not contain `$`.
   *
   * @example
   * ```ts
   * keys: {
   *   v1: process.env.ENCRYPTION_KEY_V1!,
   *   v2: process.env.ENCRYPTION_KEY_V2!,
   * }
   * ```
   */
  keys: Record<string, EncryptionKey> | KeyResolver

  /**
   * The key ID to use for new encryptions.
   * Must be present in `keys`.
   *
   * Can also be a function, for a key that depends on the current request
   * (see `createKeyContext`). When it returns `undefined`, `encrypt` throws
   * instead of falling back to another key.
   */
  currentKeyId: string | (() => string | undefined)

  /**
   * Opt-in additional authenticated data (AAD), such as a workspace ID.
   * The ciphertext is bound to it: decrypting with a different (or no) AAD
   * fails, so a value copied to another workspace can't be read there.
   *
   * AAD is not stored in the ciphertext, so the format is unchanged. Values
   * encrypted without AAD can only be decrypted without AAD; re-encrypt
   * existing values when you turn it on.
   *
   * Can be a function of the key ID, for AAD that depends on the key or the
   * current request.
   */
  aad?: string | ((keyId: string) => string | undefined)
}

export interface CryptOptions {
  /** Overrides the configured `aad` for this call. */
  aad?: string
}

export function toKeyBuffer(key: EncryptionKey): Buffer {
  if (typeof key === 'string') return crypto.parseKey(key)
  if (key.length !== 32) {
    throw new Error(
      `Encryption key must be 32 bytes (256 bits), got ${key.length} bytes`,
    )
  }
  return Buffer.from(key)
}

function assertKeyId(keyId: string): void {
  if (keyId.includes('$')) {
    throw new Error(`Invalid key ID "${keyId}": must not contain "$"`)
  }
}

export class Secrets {
  private resolveKey: (keyId: string) => Buffer | undefined
  private resolveCurrentKeyId: () => string | undefined
  private knownKeyIds?: string[]
  private resolveAad: (keyId: string) => string | undefined

  constructor(config: SecretsConfig) {
    const { keys, currentKeyId } = config

    if (typeof keys === 'function') {
      this.resolveKey = (keyId) => {
        const key = keys(keyId)
        return key === undefined ? undefined : toKeyBuffer(key)
      }
    } else {
      const parsed = new Map<string, Buffer>()
      for (const [id, key] of Object.entries(keys)) {
        assertKeyId(id)
        parsed.set(id, toKeyBuffer(key))
      }
      this.resolveKey = (keyId) => parsed.get(keyId)
      this.knownKeyIds = [...parsed.keys()]

      if (typeof currentKeyId === 'string' && !parsed.has(currentKeyId)) {
        throw new Error(
          `currentKeyId "${currentKeyId}" not found in provided keys`,
        )
      }
    }

    this.resolveCurrentKeyId =
      typeof currentKeyId === 'function' ? currentKeyId : () => currentKeyId

    const { aad } = config
    this.resolveAad = typeof aad === 'function' ? aad : () => aad
  }

  private getAad(keyId: string, options?: CryptOptions): string | undefined {
    return options && 'aad' in options ? options.aad : this.resolveAad(keyId)
  }

  private getCurrentKeyId(): string {
    const keyId = this.resolveCurrentKeyId()
    if (keyId === undefined) {
      throw new Error('No current encryption key')
    }
    return keyId
  }

  /**
   * Encrypts a plaintext value using the current active key.
   */
  encrypt(plaintext: string, options?: CryptOptions): string {
    const keyId = this.getCurrentKeyId()
    assertKeyId(keyId)
    const key = this.resolveKey(keyId)
    if (!key) {
      throw new Error(`Current key ID "${keyId}" has no key`)
    }
    return crypto.encrypt(plaintext, key, keyId, this.getAad(keyId, options))
  }

  /**
   * Decrypts a ciphertext value. Automatically selects the correct key
   * based on the key ID embedded in the ciphertext.
   */
  decrypt(ciphertext: string, options?: CryptOptions): string {
    const keyId = crypto.getKeyId(ciphertext)
    const key = this.resolveKey(keyId)

    if (!key) {
      throw new Error(
        `Unknown key ID "${keyId}" in encrypted value.` +
          (this.knownKeyIds
            ? ` Available keys: ${this.knownKeyIds.join(', ')}`
            : ''),
      )
    }

    return crypto.decrypt(ciphertext, key, this.getAad(keyId, options))
      .plaintext
  }

  /**
   * Returns true if the value is encrypted with a key other than the
   * current active key, meaning it should be re-encrypted.
   */
  needsRotation(ciphertext: string): boolean {
    return crypto.getKeyId(ciphertext) !== this.getCurrentKeyId()
  }

  /**
   * Re-encrypts a value with the current active key.
   * If the value is already encrypted with the current key, returns it unchanged.
   *
   * Pass `from` and `to` AAD to change the AAD as well, e.g. to adopt AAD
   * for values encrypted without it (`{ from: undefined, to: workspaceId }`).
   * The value is then always re-encrypted.
   */
  rotate(ciphertext: string, aad?: { from?: string; to?: string }): string {
    if (!aad && !this.needsRotation(ciphertext)) {
      return ciphertext
    }

    const plaintext = this.decrypt(ciphertext, aad && { aad: aad.from })
    return this.encrypt(plaintext, aad && { aad: aad.to })
  }

  /**
   * Checks whether a string is an encrypted value from this module.
   */
  isEncrypted(value: string): boolean {
    return crypto.isEncrypted(value)
  }
}

/**
 * Creates a Secrets instance from a single encryption key.
 * Convenience for the common case where you don't need key rotation yet.
 *
 * @example
 * ```ts
 * const secrets = createSecrets(process.env.ENCRYPTION_KEY!)
 * const encrypted = secrets.encrypt('sk-abc123')
 * const decrypted = secrets.decrypt(encrypted)
 * ```
 */
export function createSecrets(encryptionKey: string): Secrets
/**
 * Creates a Secrets instance with multiple keys for rotation support.
 *
 * @example
 * ```ts
 * const secrets = createSecrets({
 *   keys: {
 *     v1: process.env.ENCRYPTION_KEY_V1!,
 *     v2: process.env.ENCRYPTION_KEY_V2!,
 *   },
 *   currentKeyId: 'v2',
 * })
 * ```
 */
export function createSecrets(config: SecretsConfig): Secrets
export function createSecrets(configOrKey: SecretsConfig | string): Secrets {
  if (typeof configOrKey === 'string') {
    return new Secrets({
      keys: { default: configOrKey },
      currentKeyId: 'default',
    })
  }

  return new Secrets(configOrKey)
}

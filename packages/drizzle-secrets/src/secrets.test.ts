import { describe, expect, it } from 'vitest'

import { generateKey, getKeyId } from './crypto'
import { Secrets, createSecrets } from './secrets'

describe('createSecrets (single key)', () => {
  const key = generateKey()
  const secrets = createSecrets(key)

  it('encrypts and decrypts a value', () => {
    const encrypted = secrets.encrypt('my-api-key')
    const decrypted = secrets.decrypt(encrypted)
    expect(decrypted).toBe('my-api-key')
  })

  it('uses "default" as the key ID', () => {
    const encrypted = secrets.encrypt('test')
    expect(getKeyId(encrypted)).toBe('default')
  })

  it('identifies encrypted values', () => {
    const encrypted = secrets.encrypt('test')
    expect(secrets.isEncrypted(encrypted)).toBe(true)
    expect(secrets.isEncrypted('plain-text')).toBe(false)
  })
})

describe('createSecrets (multi-key)', () => {
  const keyV1 = generateKey()
  const keyV2 = generateKey()

  it('encrypts with the current key', () => {
    const secrets = createSecrets({
      keys: { v1: keyV1, v2: keyV2 },
      currentKeyId: 'v2',
    })

    const encrypted = secrets.encrypt('test')
    expect(getKeyId(encrypted)).toBe('v2')
  })

  it('decrypts values from any known key', () => {
    const secretsV1 = createSecrets({
      keys: { v1: keyV1 },
      currentKeyId: 'v1',
    })
    const encryptedWithV1 = secretsV1.encrypt('old-secret')

    const secretsBoth = createSecrets({
      keys: { v1: keyV1, v2: keyV2 },
      currentKeyId: 'v2',
    })
    expect(secretsBoth.decrypt(encryptedWithV1)).toBe('old-secret')
  })

  it('throws when decrypting with an unknown key ID', () => {
    const secrets = createSecrets({
      keys: { v2: keyV2 },
      currentKeyId: 'v2',
    })

    const secretsV1 = createSecrets({
      keys: { v1: keyV1 },
      currentKeyId: 'v1',
    })
    const encryptedWithV1 = secretsV1.encrypt('secret')

    expect(() => secrets.decrypt(encryptedWithV1)).toThrow('Unknown key ID')
  })
})

describe('key rotation', () => {
  const keyV1 = generateKey()
  const keyV2 = generateKey()

  const secretsV1 = createSecrets({
    keys: { v1: keyV1 },
    currentKeyId: 'v1',
  })

  const secretsBoth = createSecrets({
    keys: { v1: keyV1, v2: keyV2 },
    currentKeyId: 'v2',
  })

  it('detects values needing rotation', () => {
    const encrypted = secretsV1.encrypt('secret')
    expect(secretsBoth.needsRotation(encrypted)).toBe(true)
  })

  it('does not flag values already on current key', () => {
    const encrypted = secretsBoth.encrypt('secret')
    expect(secretsBoth.needsRotation(encrypted)).toBe(false)
  })

  it('rotates a value to the current key', () => {
    const encrypted = secretsV1.encrypt('rotate-me')
    const rotated = secretsBoth.rotate(encrypted)

    expect(getKeyId(rotated)).toBe('v2')
    expect(secretsBoth.decrypt(rotated)).toBe('rotate-me')
  })

  it('returns unchanged if already on current key', () => {
    const encrypted = secretsBoth.encrypt('already-current')
    const rotated = secretsBoth.rotate(encrypted)
    expect(rotated).toBe(encrypted)
  })
})

describe('Secrets constructor validation', () => {
  it('throws if currentKeyId is not in keys', () => {
    expect(
      () =>
        new Secrets({
          keys: { v1: generateKey() },
          currentKeyId: 'v2',
        }),
    ).toThrow('currentKeyId "v2" not found')
  })

  it('throws if a key is not 32 bytes', () => {
    const badKey = Buffer.alloc(16).toString('base64')
    expect(
      () =>
        new Secrets({
          keys: { v1: badKey },
          currentKeyId: 'v1',
        }),
    ).toThrow('must be 32 bytes')
  })
})

describe('key resolver', () => {
  it('resolves keys with a function', () => {
    const keys: Record<string, string> = { a: generateKey() }
    const secrets = createSecrets({ keys: (id) => keys[id], currentKeyId: 'a' })
    expect(secrets.decrypt(secrets.encrypt('x'))).toBe('x')
  })

  it('throws when the current key ID resolves to nothing', () => {
    const secrets = createSecrets({ keys: () => undefined, currentKeyId: 'a' })
    expect(() => secrets.encrypt('x')).toThrow('has no key')
  })

  it('throws when there is no current key ID', () => {
    const secrets = createSecrets({
      keys: { a: generateKey() },
      currentKeyId: () => undefined,
    })
    expect(() => secrets.encrypt('x')).toThrow('No current encryption key')
  })

  it('rejects key IDs containing "$"', () => {
    expect(() =>
      createSecrets({ keys: { a$b: generateKey() }, currentKeyId: 'a$b' }),
    ).toThrow('Invalid key ID')
  })

  it('rejects Buffer keys that are not 32 bytes', () => {
    expect(() =>
      createSecrets({ keys: { a: Buffer.alloc(16) }, currentKeyId: 'a' }),
    ).toThrow('must be 32 bytes')
  })
})

describe('AAD', () => {
  const key = generateKey()

  it('is opt-in and keeps the ciphertext format', () => {
    const secrets = createSecrets({
      keys: { v1: key },
      currentKeyId: 'v1',
      aad: 'ws_1',
    })
    const encrypted = secrets.encrypt('bound')
    expect(encrypted.split('$')).toHaveLength(5)
    expect(getKeyId(encrypted)).toBe('v1')
    expect(secrets.decrypt(encrypted)).toBe('bound')
  })

  it('fails to decrypt with a different or missing AAD', () => {
    const secrets = createSecrets({ keys: { v1: key }, currentKeyId: 'v1' })
    const encrypted = secrets.encrypt('bound', { aad: 'ws_1' })

    expect(secrets.decrypt(encrypted, { aad: 'ws_1' })).toBe('bound')
    expect(() => secrets.decrypt(encrypted, { aad: 'ws_2' })).toThrow()
    expect(() => secrets.decrypt(encrypted)).toThrow()
  })

  it('values without AAD decrypt only without AAD', () => {
    const secrets = createSecrets({ keys: { v1: key }, currentKeyId: 'v1' })
    const encrypted = secrets.encrypt('plain')
    expect(() => secrets.decrypt(encrypted, { aad: 'ws_1' })).toThrow()
  })

  it('rotate adopts AAD for existing values', () => {
    const secrets = createSecrets({ keys: { v1: key }, currentKeyId: 'v1' })
    const legacy = secrets.encrypt('migrate-me')
    const migrated = secrets.rotate(legacy, { from: undefined, to: 'ws_1' })

    expect(migrated).not.toBe(legacy)
    expect(secrets.decrypt(migrated, { aad: 'ws_1' })).toBe('migrate-me')
  })
})

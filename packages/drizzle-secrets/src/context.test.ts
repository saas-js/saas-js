import { randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

import type { ScopeKeys } from './context'
import { createKeyContext } from './context'
import { decrypt, generateKey, getKeyId, isEncrypted } from './crypto'
import { createDrizzleSecret, expose } from './drizzle'
import type { SecretValue } from './secret-value'
import { createSecrets } from './secrets'

const keysByScope: Record<string, ScopeKeys> = {
  ws_a: { keys: { v1: randomBytes(32) }, current: 'v1' },
  ws_b: { keys: { v1: generateKey() }, current: 'v1' },
}

function setup(options: Partial<Parameters<typeof createKeyContext>[0]> = {}) {
  const load = vi.fn(async (scopeId: string) => {
    const keys = keysByScope[scopeId]
    if (!keys) throw new Error(`unknown scope ${scopeId}`)
    return keys
  })
  return { ctx: createKeyContext({ load, ...options }), load }
}

describe('run', () => {
  it('encrypts with the scope key as <scopeId>.<version>', async () => {
    const { ctx } = setup()
    const encrypted = await ctx.run('ws_a', () => ctx.secrets.encrypt('a'))

    expect(getKeyId(encrypted)).toBe('ws_a.v1')
    expect(await ctx.run('ws_a', () => ctx.secrets.decrypt(encrypted))).toBe(
      'a',
    )
  })

  it('keeps the scope across async work', async () => {
    const { ctx } = setup()
    const encrypted = await ctx.run('ws_b', async () => {
      await new Promise((r) => setTimeout(r, 1))
      return ctx.secrets.encrypt('later')
    })
    expect(getKeyId(encrypted)).toBe('ws_b.v1')
  })

  it('exposes the active scope', async () => {
    const { ctx } = setup()
    expect(ctx.current()).toBeUndefined()
    expect(await ctx.run('ws_a', () => ctx.current())).toEqual({
      scopeId: 'ws_a',
      keyId: 'ws_a.v1',
    })
  })

  it('throws when encrypting with no active scope', () => {
    const { ctx } = setup()
    expect(() => ctx.secrets.encrypt('x')).toThrow('No active scope')
  })

  it('refuses to decrypt another scope’s value', async () => {
    const { ctx } = setup()
    const encrypted = await ctx.run('ws_a', () => ctx.secrets.encrypt('a'))

    await expect(
      ctx.run('ws_b', () => ctx.secrets.decrypt(encrypted)),
    ).rejects.toThrow(
      'Value belongs to scope "ws_a", but the active scope is "ws_b"',
    )
    expect(() => ctx.secrets.decrypt(encrypted)).toThrow(
      'Value belongs to scope "ws_a", but no scope is active',
    )
  })

  it('handles scope IDs that contain dots', async () => {
    const ctx = createKeyContext({ load: () => keysByScope.ws_a! })
    const encrypted = await ctx.run('org.ws.1', () => ctx.secrets.encrypt('x'))
    expect(getKeyId(encrypted)).toBe('org.ws.1.v1')
    await expect(
      ctx.run('org.ws', () => ctx.secrets.decrypt(encrypted)),
    ).rejects.toThrow('belongs to scope "org.ws.1"')
  })
})

describe('forScope', () => {
  it('returns Secrets bound to a scope without an active scope', async () => {
    const { ctx } = setup()
    const a = await ctx.forScope('ws_a')
    const encrypted = a.encrypt('manual')

    expect(getKeyId(encrypted)).toBe('ws_a.v1')
    expect(a.decrypt(encrypted)).toBe('manual')
    expect(await ctx.run('ws_a', () => ctx.secrets.decrypt(encrypted))).toBe(
      'manual',
    )
  })

  it('ignores the active scope', async () => {
    const { ctx } = setup()
    const b = await ctx.forScope('ws_b')
    const encrypted = await ctx.run('ws_a', () => b.encrypt('x'))
    expect(getKeyId(encrypted)).toBe('ws_b.v1')
  })
})

describe('aad', () => {
  it('binds values to the scope ID by default', async () => {
    // Two scopes sharing one key: AAD still keeps them apart.
    const shared = generateKey()
    const ctx = createKeyContext({
      load: () => ({ keys: { v1: shared }, current: 'v1' }),
    })
    const encrypted = await ctx.run('ws_a', () => ctx.secrets.encrypt('a'))
    const key = Buffer.from(shared, 'base64')

    expect(decrypt(encrypted, key, 'ws_a').plaintext).toBe('a')
    expect(() => decrypt(encrypted, key)).toThrow()
  })

  it('can be turned off', async () => {
    const { ctx } = setup({ aad: false })
    const encrypted = await ctx.run('ws_a', () => ctx.secrets.encrypt('a'))
    const key = keysByScope.ws_a!.keys.v1 as Buffer
    expect(decrypt(encrypted, key).plaintext).toBe('a')
  })
})

describe('fallbackKeys', () => {
  const legacyKey = generateKey()
  const legacy = createSecrets(legacyKey).encrypt('old')

  it('decrypts legacy values in and out of a scope', async () => {
    const { ctx } = setup({ fallbackKeys: { default: legacyKey } })
    expect(ctx.secrets.decrypt(legacy)).toBe('old')
    expect(await ctx.run('ws_a', () => ctx.secrets.decrypt(legacy))).toBe('old')
  })

  it('rotate moves legacy values to the scope key with AAD', async () => {
    const { ctx } = setup({ fallbackKeys: { default: legacyKey } })
    const rotated = await ctx.run('ws_a', () => ctx.secrets.rotate(legacy))

    expect(getKeyId(rotated)).toBe('ws_a.v1')
    const key = keysByScope.ws_a!.keys.v1 as Buffer
    expect(decrypt(rotated, key, 'ws_a').plaintext).toBe('old')
  })

  it('is never used to encrypt', () => {
    const { ctx } = setup({ fallbackKeys: { default: legacyKey } })
    expect(() => ctx.secrets.encrypt('x')).toThrow('No active scope')
  })
})

describe('key loading', () => {
  it('caches loads and shares concurrent ones', async () => {
    const { ctx, load } = setup()
    await Promise.all([
      ctx.run('ws_a', () => {}),
      ctx.run('ws_a', () => {}),
      ctx.forScope('ws_a'),
    ])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('reloads after invalidate', async () => {
    const { ctx, load } = setup()
    await ctx.run('ws_a', () => {})
    ctx.invalidate('ws_a')
    await ctx.run('ws_a', () => {})
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('reloads after the TTL', async () => {
    vi.useFakeTimers()
    try {
      const { ctx, load } = setup({ cache: { ttl: 1000 } })
      await ctx.run('ws_a', () => {})
      vi.advanceTimersByTime(1001)
      await ctx.run('ws_a', () => {})
      expect(load).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('evicts the least recently used scope', async () => {
    const { ctx, load } = setup({ cache: { max: 1 } })
    await ctx.run('ws_a', () => {})
    await ctx.run('ws_b', () => {})
    await ctx.run('ws_a', () => {})
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('does not cache failed loads', async () => {
    let fail = true
    const load = vi.fn(async () => {
      if (fail) throw new Error('kms down')
      return keysByScope.ws_a!
    })
    const ctx = createKeyContext({ load })

    await expect(ctx.run('ws_a', () => {})).rejects.toThrow('kms down')
    fail = false
    await expect(ctx.run('ws_a', () => 'ok')).resolves.toBe('ok')
  })

  it('loads every time with cache: false', async () => {
    const { ctx, load } = setup({ cache: false })
    await ctx.run('ws_a', () => {})
    await ctx.run('ws_a', () => {})
    expect(load).toHaveBeenCalledTimes(2)
  })

  it('validates loaded keys', async () => {
    const ctx = createKeyContext({
      load: () => ({ keys: { v1: generateKey() }, current: 'v2' }),
    })
    await expect(ctx.run('ws', () => {})).rejects.toThrow(
      'Current version "v2" not found',
    )

    const dotted = createKeyContext({
      load: () => ({ keys: { 'v.1': generateKey() }, current: 'v.1' }),
    })
    await expect(dotted.run('ws', () => {})).rejects.toThrow(
      'Invalid key version',
    )
  })
})

describe('drizzle column', () => {
  it('accepts the context and uses the active scope', async () => {
    const { ctx } = setup()
    const secret = createDrizzleSecret(ctx)
    // @ts-expect-error - accessing protected config for testing
    const params = secret('api_key', { mode: 'decrypt' }).config
      .customTypeParams as {
      toDriver: (v: string) => string
      fromDriver: (v: string) => SecretValue
    }

    expect(() => params.toDriver('sk-123')).toThrow('No active scope')

    const stored = await ctx.run('ws_a', () =>
      params.toDriver('sk-live-abcdef1234'),
    )
    expect(isEncrypted(stored)).toBe(true)
    expect(getKeyId(stored)).toBe('ws_a.v1')
    const read = await ctx.run('ws_a', () => params.fromDriver(stored))
    expect(expose(read)).toBe('sk-live-abcdef1234')
  })
})

import { eq } from 'drizzle-orm'
import { sqliteTable, text } from 'drizzle-orm/sqlite-core'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

import { generateKey, isEncrypted } from './crypto'
import { createDrizzleSecret as createPgSecret } from './drizzle'
import { SecretValue, createDrizzleSecret, expose } from './sqlite'

const key = generateKey()
const secret = createDrizzleSecret(key)

function mappers(col: unknown) {
  // @ts-expect-error - accessing protected config for testing
  return col.config.customTypeParams as {
    dataType: () => string
    toDriver: (value: string) => string
    fromDriver: (value: string) => string | SecretValue
  }
}

const hasNodeSqlite = (() => {
  try {
    createRequire(import.meta.url)('node:sqlite')
    return true
  } catch {
    return false
  }
})()

describe('sqlite column', () => {
  it('maps to text', () => {
    expect(mappers(secret('col')).dataType()).toBe('text')
  })

  it('encrypts on write and masks on read by default', () => {
    const { toDriver, fromDriver } = mappers(secret('col'))
    const encrypted = toDriver('sk-live-abcdef1234')
    expect(isEncrypted(encrypted)).toBe(true)
    expect(fromDriver(encrypted)).toBe('••••1234')
  })

  it('returns a SecretValue in decrypt mode', () => {
    const { toDriver, fromDriver } = mappers(secret('col', { mode: 'decrypt' }))
    const value = fromDriver(toDriver('sk-live-abcdef1234'))
    expect(value).toBeInstanceOf(SecretValue)
    expect(expose(value)).toBe('sk-live-abcdef1234')
  })

  it('returns ciphertext in encrypted mode', () => {
    const { toDriver, fromDriver } = mappers(
      secret('col', { mode: 'encrypted' }),
    )
    const encrypted = toDriver('my-secret')
    expect(fromDriver(encrypted)).toBe(encrypted)
  })

  it('returns the decrypted string in plaintext mode', () => {
    const { toDriver, fromDriver } = mappers(
      secret('col', { mode: 'plaintext' }),
    )
    const encrypted = toDriver('sk-live-abcdef1234')
    expect(isEncrypted(encrypted)).toBe(true)
    expect(fromDriver(encrypted)).toBe('sk-live-abcdef1234')
  })

  it('applies factory and column masks', () => {
    const s = createDrizzleSecret(key, { mask: { visible: 0 } })
    expect(
      mappers(s('a')).fromDriver(secret.secrets.encrypt('sk-live-abcdef1234')),
    ).toBe('••••')
    expect(
      mappers(s('b', { mask: { visible: 2 } })).fromDriver(
        secret.secrets.encrypt('sk-live-abcdef1234'),
      ),
    ).toBe('••••34')
  })

  it('reads values written by the Postgres column', () => {
    const pg = createPgSecret(key)
    const pgParams = mappers(pg('col'))
    const encrypted = pgParams.toDriver('sk-live-abcdef1234')
    const { fromDriver } = mappers(secret('col', { mode: 'decrypt' }))
    expect(expose(fromDriver(encrypted))).toBe('sk-live-abcdef1234')
  })
})

describe.skipIf(!hasNodeSqlite)('sqlite database round trip', () => {
  const integrations = sqliteTable('integrations', {
    id: text('id').primaryKey(),
    apiKey: secret('api_key'),
    refreshToken: secret('refresh_token', { mode: 'decrypt' }),
    raw: secret('raw', { mode: 'encrypted' }),
  })

  it('stores ciphertext and reads it back per mode', async () => {
    const { drizzle } = await import('drizzle-orm/node-sqlite')
    const db = drizzle(':memory:')
    db.$client.exec(
      'create table integrations (id text primary key, api_key text, refresh_token text, raw text)',
    )

    await db.insert(integrations).values({
      id: '1',
      apiKey: 'sk-live-abcdef1234',
      refreshToken: 'rt-live-abcdef5678',
      raw: 'raw-secret-value',
    })

    const stored = db.$client
      .prepare('select api_key, refresh_token, raw from integrations')
      .get() as Record<string, string>
    for (const value of Object.values(stored)) {
      expect(isEncrypted(value)).toBe(true)
    }

    const [row] = await db
      .select()
      .from(integrations)
      .where(eq(integrations.id, '1'))
    expect(row.apiKey).toBe('••••1234')
    expect(row.refreshToken).toBeInstanceOf(SecretValue)
    expect(expose(row.refreshToken!)).toBe('rt-live-abcdef5678')
    expect(secret.secrets.decrypt(row.raw!)).toBe('raw-secret-value')

    await db
      .update(integrations)
      .set({ refreshToken: row.refreshToken })
      .where(eq(integrations.id, '1'))
    const [updated] = await db.select().from(integrations)
    expect(expose(updated.refreshToken!)).toBe('rt-live-abcdef5678')
  })
})

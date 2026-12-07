import { AsyncLocalStorage } from 'node:async_hooks'

import type { EncryptionKey, KeyResolver } from './secrets'
import { Secrets, toKeyBuffer } from './secrets'

/**
 * The keys of one scope, returned by `load`. Keys are named by version
 * (`v1`, `v2`, …); the full key ID stored in ciphertexts is
 * `<scopeId>.<version>`.
 */
export interface ScopeKeys {
  /** Keys by version. Base64 strings or 32-byte Buffers (e.g. KMS plaintext). */
  keys: Record<string, EncryptionKey>
  /** The version used for new encryptions. */
  current: string
}

export interface KeyContextOptions {
  /**
   * Loads the keys of a scope, such as a workspace. Typically reads the
   * scope's wrapped data key(s) and unwraps them with a KMS.
   * Results are cached (see `cache`).
   */
  load: (scopeId: string) => ScopeKeys | Promise<ScopeKeys>

  /**
   * Bind each value to its scope ID with AAD, so it can't be decrypted
   * under another scope even if two scopes share a key. Applies to scope
   * keys only; values under `fallbackKeys` are read without AAD.
   *
   * @default true
   */
  aad?: boolean

  /**
   * Caches loaded keys in memory. `false` loads on every `run`/`forScope`.
   *
   * @default { ttl: 300_000, max: 1000 }
   */
  cache?: false | { ttl?: number; max?: number }

  /**
   * Keys that are not tied to a scope, used to decrypt values written
   * before you adopted scoped keys (e.g. `{ default: ENCRYPTION_KEY }`).
   * Never used to encrypt. `rotate()` inside a scope moves a value to the
   * scope key.
   */
  fallbackKeys?: Record<string, EncryptionKey> | KeyResolver
}

export interface KeyContext {
  /**
   * A `Secrets` instance that uses the active scope's keys. This is what
   * columns use (`createDrizzleSecret(keyContext)`), and what to call for
   * manual `encrypt`/`decrypt` inside `run()`.
   */
  secrets: Secrets

  /**
   * Loads the scope's keys and runs `fn` with that scope active, including
   * all async work `fn` starts. Use it in request middleware, and in jobs
   * that query the database for a scope.
   *
   * @example
   * ```ts
   * app.use((c, next) => keyContext.run(c.get('workspaceId'), next))
   * ```
   */
  run<T>(scopeId: string, fn: () => T | Promise<T>): Promise<T>

  /**
   * Returns a `Secrets` instance bound to one scope, independent of the
   * active scope. For calling `encrypt`/`decrypt` yourself where no scope is
   * active, such as scripts or a job looping over scopes.
   *
   * Columns don't use it: for database reads and writes, use `run()`.
   */
  forScope(scopeId: string): Promise<Secrets>

  /**
   * Drops cached keys for a scope, or for all scopes when called without an
   * ID. Call it after rotating or deleting a scope's key.
   */
  invalidate(scopeId?: string): void

  /** The active scope ID and its current key ID, if a scope is active. */
  current(): { scopeId: string; keyId: string } | undefined
}

interface LoadedScope {
  scopeId: string
  keys: Map<string, Buffer>
  currentKeyId: string
}

const SCOPE_SEPARATOR = '.'

function parseScopeId(keyId: string): string | undefined {
  const index = keyId.lastIndexOf(SCOPE_SEPARATOR)
  return index > 0 ? keyId.slice(0, index) : undefined
}

function assertScopeId(scopeId: string): void {
  if (!scopeId || scopeId.includes('$')) {
    throw new Error(
      `Invalid scope ID "${scopeId}": must be non-empty without "$"`,
    )
  }
}

function toLoadedScope(scopeId: string, loaded: ScopeKeys): LoadedScope {
  const keys = new Map<string, Buffer>()
  for (const [version, key] of Object.entries(loaded.keys)) {
    if (
      !version ||
      version.includes(SCOPE_SEPARATOR) ||
      version.includes('$')
    ) {
      throw new Error(
        `Invalid key version "${version}" for scope "${scopeId}": ` +
          'must be non-empty without "." or "$"',
      )
    }
    keys.set(`${scopeId}${SCOPE_SEPARATOR}${version}`, toKeyBuffer(key))
  }

  const currentKeyId = `${scopeId}${SCOPE_SEPARATOR}${loaded.current}`
  if (!keys.has(currentKeyId)) {
    throw new Error(
      `Current version "${loaded.current}" not found in keys for scope "${scopeId}"`,
    )
  }

  return { scopeId, keys, currentKeyId }
}

function toResolver(
  keys: Record<string, EncryptionKey> | KeyResolver | undefined,
): KeyResolver {
  if (!keys) return () => undefined
  if (typeof keys === 'function') return keys
  return (keyId) => (Object.hasOwn(keys, keyId) ? keys[keyId] : undefined)
}

/**
 * Scoped encryption keys, such as a key per workspace.
 *
 * Each scope has its own keys, loaded on demand (e.g. unwrapped with a KMS)
 * and cached. Inside `run(scopeId, fn)`, columns encrypt and decrypt with
 * that scope's keys. Encrypting with no active scope throws instead of
 * falling back to a shared key, and a value from another scope can't be
 * decrypted.
 *
 * @example
 * ```ts
 * import { createKeyContext } from 'drizzle-secrets/context'
 * import { createDrizzleSecret } from 'drizzle-secrets/pg'
 *
 * export const keyContext = createKeyContext({
 *   load: async (workspaceId) => {
 *     const ws = await getWorkspace(workspaceId)
 *     return { keys: { v1: await kmsDecrypt(ws.wrappedKey) }, current: 'v1' }
 *   },
 * })
 *
 * const secret = createDrizzleSecret(keyContext)
 *
 * // middleware
 * app.use((c, next) => keyContext.run(c.get('workspaceId'), next))
 * ```
 */
export function createKeyContext(options: KeyContextOptions): KeyContext {
  const { load, aad = true, fallbackKeys } = options
  const cacheOptions =
    options.cache === false
      ? undefined
      : { ttl: 300_000, max: 1000, ...options.cache }

  const storage = new AsyncLocalStorage<LoadedScope>()
  const fallback = toResolver(fallbackKeys)
  const cache = new Map<
    string,
    { scope: Promise<LoadedScope>; expires: number }
  >()

  function loadScope(scopeId: string): Promise<LoadedScope> {
    assertScopeId(scopeId)
    if (!cacheOptions) {
      return Promise.resolve(load(scopeId)).then((k) =>
        toLoadedScope(scopeId, k),
      )
    }

    const hit = cache.get(scopeId)
    if (hit && hit.expires > Date.now()) {
      // Move to the end, so the map's first entry is the least recently used.
      cache.delete(scopeId)
      cache.set(scopeId, hit)
      return hit.scope
    }

    const scope = Promise.resolve()
      .then(() => load(scopeId))
      .then((k) => toLoadedScope(scopeId, k))
    const entry = { scope, expires: Date.now() + cacheOptions.ttl }
    cache.delete(scopeId)
    cache.set(scopeId, entry)
    if (cache.size > cacheOptions.max) {
      cache.delete(cache.keys().next().value!)
    }
    // Don't cache failures.
    scope.catch(() => {
      if (cache.get(scopeId) === entry) cache.delete(scopeId)
    })
    return scope
  }

  function createScopedSecrets(
    getScope: () => LoadedScope | undefined,
  ): Secrets {
    return new Secrets({
      keys: (keyId) => {
        const scope = getScope()
        const key = scope?.keys.get(keyId)
        if (key) return key

        const fallbackKey = fallback(keyId)
        if (fallbackKey) return fallbackKey

        const valueScopeId = parseScopeId(keyId)
        if (valueScopeId !== undefined && valueScopeId !== scope?.scopeId) {
          throw new Error(
            scope
              ? `Value belongs to scope "${valueScopeId}", but the active scope is "${scope.scopeId}"`
              : `Value belongs to scope "${valueScopeId}", but no scope is active. ` +
                'Use keyContext.run(scopeId, fn) or keyContext.forScope(scopeId).',
          )
        }
        return undefined
      },
      currentKeyId: () => {
        const scope = getScope()
        if (!scope) {
          throw new Error(
            'No active scope to encrypt with. Use keyContext.run(scopeId, fn) ' +
              'or keyContext.forScope(scopeId).',
          )
        }
        return scope.currentKeyId
      },
      aad: (keyId) => {
        if (!aad) return undefined
        const scope = getScope()
        return scope?.keys.has(keyId) ? scope.scopeId : undefined
      },
    })
  }

  return {
    secrets: createScopedSecrets(() => storage.getStore()),

    async run(scopeId, fn) {
      const scope = await loadScope(scopeId)
      return storage.run(scope, fn)
    },

    async forScope(scopeId) {
      const scope = await loadScope(scopeId)
      return createScopedSecrets(() => scope)
    },

    invalidate(scopeId) {
      if (scopeId === undefined) cache.clear()
      else cache.delete(scopeId)
    },

    current() {
      const scope = storage.getStore()
      return scope && { scopeId: scope.scopeId, keyId: scope.currentKeyId }
    },
  }
}

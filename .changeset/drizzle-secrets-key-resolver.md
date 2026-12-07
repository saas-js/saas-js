---
'drizzle-secrets': minor
---

`SecretsConfig.keys` can be a function that resolves a key by its ID, and `currentKeyId` can be a function, for keys loaded at runtime. Keys can be 32-byte Buffers as well as base64 strings.

Key IDs containing `$` now throw when the `Secrets` instance is created. They produced values that could not be decrypted.

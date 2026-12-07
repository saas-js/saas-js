---
'drizzle-secrets': minor
---

Add opt-in AAD (additional authenticated data) to bind a ciphertext to a value such as a workspace ID. Decrypting with a different or missing AAD fails.

Set it with `createSecrets({ ..., aad })` or per call with `encrypt(value, { aad })` and `decrypt(value, { aad })`. AAD isn't stored, so the ciphertext format doesn't change. `rotate(value, { from, to })` re-encrypts existing values with a new AAD.

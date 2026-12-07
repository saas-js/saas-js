---
'drizzle-secrets': minor
---

Add the `'plaintext'` read mode. Values are encrypted at rest and read back as the decrypted string, for columns that a library reads and writes itself, such as Better Auth's OAuth tokens:

```ts
accessToken: secret('access_token', { mode: 'plaintext' }),
refreshToken: secret('refresh_token', { mode: 'plaintext' }),
idToken: secret('id_token', { mode: 'plaintext' }),
```

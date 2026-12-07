---
'drizzle-secrets': minor
---

SQLite support. Import `createDrizzleSecret` from `drizzle-secrets/sqlite` to add encrypted columns to `sqliteTable`s (libSQL/Turso, better-sqlite3, `bun:sqlite`, `node:sqlite`, D1). It has the same read modes, masking and key rotation as the Postgres column, and writes the same ciphertext format, so values move between dialects unchanged.

// Low-level key/value access over the D1 `store` table (see migrations/).
// Application code should prefer createStorage() in ./storage.ts; this is
// the generic primitive it is built on. No-ops when no DB binding exists.

export interface Database {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, ttlSeconds?: number): Promise<void>;
  delete(key: string): Promise<void>;
}

export function createDatabase(env: CloudflareBindings): Database {
  const db = (env as { DB?: D1Database }).DB;

  return {
    async get(key) {
      if (!db) return null;
      const row = await db
        .prepare("SELECT value, expires_at FROM store WHERE key = ?")
        .bind(key)
        .first<{ value: string; expires_at: number | null }>();
      if (!row) return null;
      if (row.expires_at !== null && row.expires_at <= Date.now()) return null;
      return row.value;
    },
    async put(key, value, ttlSeconds) {
      if (!db) return;
      const expiresAt = ttlSeconds ? Date.now() + ttlSeconds * 1000 : null;
      await db
        .prepare(
          "INSERT INTO store (key, value, expires_at) VALUES (?, ?, ?) " +
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at",
        )
        .bind(key, value, expiresAt)
        .run();
    },
    async delete(key) {
      if (!db) return;
      await db.prepare("DELETE FROM store WHERE key = ?").bind(key).run();
    },
  };
}

// Framework-agnostic storage wrapper (no grammY/Hono imports).
// Uses the KV binding if configured in wrangler.jsonc; otherwise no-ops.
// Add D1 queries here as the schema grows, and reuse from bot/, routes/, cron.

export interface Database {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, ttlSeconds?: number): Promise<void>;
  delete(key: string): Promise<void>;
}

export function createDatabase(env: CloudflareBindings): Database {
  const kv = (env as { KV?: KVNamespace }).KV;

  return {
    async get(key) {
      return kv ? kv.get(key) : null;
    },
    async put(key, value, ttlSeconds) {
      if (!kv) return;
      await kv.put(key, value, ttlSeconds ? { expirationTtl: ttlSeconds } : undefined);
    },
    async delete(key) {
      if (!kv) return;
      await kv.delete(key);
    },
  };
}

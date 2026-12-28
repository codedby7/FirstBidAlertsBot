-- Generic key/value store on D1 (replaces KV; higher read/write limits).
-- Keys: user:{id}, seen:{hash}, job:{urlHash}, search:{token}, feedstate:{urlHash}
CREATE TABLE IF NOT EXISTS store (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  expires_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_store_expires ON store(expires_at);
CREATE INDEX IF NOT EXISTS idx_store_key_prefix ON store(key);

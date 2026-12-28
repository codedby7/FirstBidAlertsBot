-- Normalized multi-user tables (SaaS): one row per user + one row per keyword.
-- Replaces the JSON blobs previously stored under `user:{id}` keys in `store`.
CREATE TABLE IF NOT EXISTS users (
  user_id INTEGER PRIMARY KEY,
  paused INTEGER NOT NULL DEFAULT 0,
  last_force_fetch_at INTEGER,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_keywords (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  keyword TEXT NOT NULL,
  UNIQUE (user_id, keyword)
);

CREATE INDEX IF NOT EXISTS idx_user_keywords_keyword ON user_keywords(keyword);
CREATE INDEX IF NOT EXISTS idx_users_paused ON users(paused);

-- Backfill from legacy JSON rows in `store`, then remove them.
INSERT OR IGNORE INTO users (user_id, paused, last_force_fetch_at, created_at, updated_at)
SELECT
  CAST(substr(key, 6) AS INTEGER),
  COALESCE(json_extract(value, '$.paused'), 0),
  json_extract(value, '$.lastForceFetchAt'),
  COALESCE(json_extract(value, '$.createdAt'), ''),
  COALESCE(json_extract(value, '$.updatedAt'), '')
FROM store
WHERE key LIKE 'user:%';

INSERT OR IGNORE INTO user_keywords (user_id, keyword)
SELECT CAST(substr(s.key, 6) AS INTEGER), je.value
FROM store s, json_each(s.value, '$.keywords') je
WHERE s.key LIKE 'user:%';

DELETE FROM store WHERE key LIKE 'user:%';

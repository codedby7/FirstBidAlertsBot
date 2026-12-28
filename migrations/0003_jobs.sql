-- Normalized job archive + dedupe keys (replaces `job:{hash}` / `seen:{hash}`
-- JSON rows in the generic `store` table).
CREATE TABLE IF NOT EXISTS jobs (
  url_hash TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  item_id TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  url TEXT NOT NULL,
  budget TEXT,
  category TEXT,
  company TEXT,
  location TEXT,
  published_at TEXT,
  expires_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_jobs_source ON jobs(source);
CREATE INDEX IF NOT EXISTS idx_jobs_published ON jobs(published_at);
CREATE INDEX IF NOT EXISTS idx_jobs_category ON jobs(category);

CREATE TABLE IF NOT EXISTS job_tags (
  url_hash TEXT NOT NULL REFERENCES jobs(url_hash) ON DELETE CASCADE,
  tag TEXT NOT NULL,
  PRIMARY KEY (url_hash, tag)
);

CREATE INDEX IF NOT EXISTS idx_job_tags_tag ON job_tags(tag);

CREATE TABLE IF NOT EXISTS seen_keys (
  key TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_seen_keys_expires ON seen_keys(expires_at);

-- Backfill jobs from legacy JSON rows in `store`.
INSERT OR IGNORE INTO jobs (url_hash, source, item_id, title, summary, url, budget, category, company, location, published_at, expires_at, created_at)
SELECT
  substr(key, 5),
  COALESCE(json_extract(value, '$.source'), ''),
  COALESCE(json_extract(value, '$.id'), ''),
  COALESCE(json_extract(value, '$.title'), ''),
  COALESCE(json_extract(value, '$.summary'), ''),
  COALESCE(json_extract(value, '$.url'), ''),
  json_extract(value, '$.budget'),
  json_extract(value, '$.category'),
  json_extract(value, '$.company'),
  json_extract(value, '$.location'),
  json_extract(value, '$.publishedAt'),
  json_extract(value, '$.expiresAt'),
  COALESCE(json_extract(value, '$.publishedAt'), '')
FROM store
WHERE key LIKE 'job:%';

INSERT OR IGNORE INTO job_tags (url_hash, tag)
SELECT substr(s.key, 5), je.value
FROM store s, json_each(s.value, '$.tags') je
WHERE s.key LIKE 'job:%';

INSERT OR IGNORE INTO seen_keys (key, expires_at)
SELECT substr(key, 6), expires_at
FROM store
WHERE key LIKE 'seen:%' AND expires_at IS NOT NULL;

DELETE FROM store WHERE key LIKE 'job:%' OR key LIKE 'seen:%';

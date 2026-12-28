-- Review fixes: delivery tracking + created_at index for retention pruning.
CREATE TABLE IF NOT EXISTS deliveries (
  user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  url_hash TEXT NOT NULL REFERENCES jobs(url_hash) ON DELETE CASCADE,
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, url_hash)
);

CREATE INDEX IF NOT EXISTS idx_deliveries_url_hash ON deliveries(url_hash);
CREATE INDEX IF NOT EXISTS idx_jobs_created ON jobs(created_at);

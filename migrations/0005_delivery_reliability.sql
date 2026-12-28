-- Delivery reliability + retention by last-seen:
-- - deliveries gain status (pending -> sent) and the matched keyword, so a
--   crashed run's pending sends can be recovered on the next poll.
-- - jobs gain last_seen_at (epoch ms) so retention prunes only listings that
--   have stopped appearing in feeds, plus claim_token used by the atomic
--   claim-and-archive batch (conditional pending inserts key off it).
ALTER TABLE deliveries ADD COLUMN status TEXT NOT NULL DEFAULT 'sent';
ALTER TABLE deliveries ADD COLUMN keyword TEXT;

ALTER TABLE jobs ADD COLUMN last_seen_at INTEGER;
ALTER TABLE jobs ADD COLUMN claim_token TEXT;

UPDATE jobs
SET last_seen_at = CAST(strftime('%s', created_at) AS INTEGER) * 1000
WHERE created_at IS NOT NULL AND strftime('%s', created_at) IS NOT NULL;

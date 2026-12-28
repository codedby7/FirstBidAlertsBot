import {
  FORCE_FETCH_USER_COOLDOWN_SECONDS,
  JOB_ARCHIVE_TTL_SECONDS,
  JOB_RETENTION_DAYS,
  MAX_KEYWORDS,
  SEARCH_TOKEN_TTL_SECONDS,
  SEEN_TTL_SECONDS,
} from "../utils/constants";
import { canonicalizeUrl, normalizeKeyword, parseJobDate, sha256Hex } from "./matcher";
import type { JobItem } from "./feeds";

// Framework-agnostic storage (no grammY/Hono imports).
// Backed by Cloudflare D1 (generic `store` table, see migrations/) when the
// DB binding is configured; falls back to an in-isolate in-memory store so
// local dev/tests without D1 still work (data lost on restart).

export interface UserRecord {
  userId: number;
  keywords: string[];
  paused: boolean;
  /** Epoch ms of this user's last /refresh force-fetch (per-user 1/hour limit). */
  lastForceFetchAt?: number;
  createdAt: string;
  updatedAt: string;
}

export type AddKeywordResult =
  | { ok: true; user: UserRecord }
  | { ok: false; reason: "limit" | "duplicate" | "empty" | "too-long"; user: UserRecord };

const memoryStore = new Map<string, { value: string; expiresAt: number | null }>();
const memoryUsers = new Map<number, UserRecord>();
const memoryJobs = new Map<string, JobItem>();
const memoryDeliveries = new Set<string>(); // `${userId}:${urlHash}` (sent)
const memoryPendingDeliveries = new Map<
  string,
  { userId: number; urlHash: string; keyword: string }
>(); // `${userId}:${urlHash}` -> pending delivery

export interface StoreWrite {
  key: string;
  value: string;
  ttlSeconds?: number;
}

/** Per-feed fetch state: HTTP validators + poll/force timing. */
export interface FeedState {
  etag?: string;
  lastModified?: string;
  /** Epoch ms of the last poll attempt for this feed. */
  lastPolledAt?: number;
  /** Epoch ms of the last force-fetch of this feed (global 1-minute gap). */
  lastForcedAt?: number;
}

const userKey = (userId: number) => `user:${userId}`;
const seenKey = (key: string) => `seen:${key}`;
const jobArchiveKey = (urlHash: string) => `job:${urlHash}`;
const searchKey = (token: string) => `search:${token}`;
const feedStateKey = (urlHash: string) => `feedstate:${urlHash}`;

function blankUser(userId: number): UserRecord {
  const now = new Date().toISOString();
  return { userId, keywords: [], paused: false, createdAt: now, updatedAt: now };
}

export const FORCE_FETCH_USER_COOLDOWN_MS = FORCE_FETCH_USER_COOLDOWN_SECONDS * 1000;

export function createStorage(env: CloudflareBindings) {
  const db = (env as { DB?: D1Database }).DB;

  // ── Generic key/value layer over D1 (or memory) ──────────────────────────

  async function rawGet(key: string): Promise<string | null> {
    if (db) {
      const row = await db
        .prepare("SELECT value, expires_at FROM store WHERE key = ?")
        .bind(key)
        .first<{ value: string; expires_at: number | null }>();
      if (!row) return null;
      if (row.expires_at !== null && row.expires_at <= Date.now()) return null;
      return row.value;
    }
    const hit = memoryStore.get(key);
    if (!hit) return null;
    if (hit.expiresAt !== null && hit.expiresAt <= Date.now()) return null;
    return hit.value;
  }

  async function rawPut(key: string, value: string, ttlSeconds?: number): Promise<void> {
    const expiresAt = ttlSeconds ? Date.now() + ttlSeconds * 1000 : null;
    if (db) {
      await db
        .prepare(
          "INSERT INTO store (key, value, expires_at) VALUES (?, ?, ?) " +
            "ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at",
        )
        .bind(key, value, expiresAt)
        .run();
      return;
    }
    memoryStore.set(key, { value, expiresAt });
  }

  async function rawListKeys(prefix: string, limit: number): Promise<string[]> {
    if (db) {
      const res = await db
        .prepare(
          "SELECT key FROM store WHERE key LIKE ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY key LIMIT ?",
        )
        .bind(`${prefix}%`, Date.now(), limit)
        .all<{ key: string }>();
      return res.results.map((r) => r.key);
    }
    const now = Date.now();
    return [...memoryStore.entries()]
      .filter(([k, v]) => k.startsWith(prefix) && (v.expiresAt === null || v.expiresAt > now))
      .map(([k]) => k)
      .slice(0, limit);
  }

  /**
   * Write many keys in bulk: on D1 this uses db.batch() (one round-trip per
   * chunk of 25 statements, atomically) instead of one INSERT per key —
   * critical for staying within D1 free-tier write limits during feed polls.
   * Each statement binds only a few parameters (D1 allows 100 bound
   * parameters per query); IN-list reads are chunked at 90 keys for the same reason.
   */
  async function batchWrite(writes: StoreWrite[]): Promise<void> {
    if (writes.length === 0) return;
    if (db) {
      for (let i = 0; i < writes.length; i += 25) {
        const chunk = writes.slice(i, i + 25);
        const stmts = chunk.map((w) =>
          db
            .prepare(
              "INSERT INTO store (key, value, expires_at) VALUES (?, ?, ?) " +
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at",
            )
            .bind(w.key, w.value, w.ttlSeconds ? Date.now() + w.ttlSeconds * 1000 : null),
        );
        await db.batch(stmts);
      }
      return;
    }
    for (const w of writes) {
      memoryStore.set(w.key, {
        value: w.value,
        expiresAt: w.ttlSeconds ? Date.now() + w.ttlSeconds * 1000 : null,
      });
    }
  }

  /** Bulk dedupe check: which raw seen-keys exist? One query per ≤90 keys (D1 allows 100 bound params/query). */
  async function filterSeen(rawKeys: string[]): Promise<Set<string>> {
    const found = new Set<string>();
    if (rawKeys.length === 0) return found;
    if (db) {
      const now = Date.now();
      for (let i = 0; i < rawKeys.length; i += 90) {
        const chunk = [...new Set(rawKeys.slice(i, i + 90))];
        const placeholders = chunk.map(() => "?").join(", ");
        const res = await db
          .prepare(`SELECT key FROM seen_keys WHERE key IN (${placeholders}) AND expires_at > ?`)
          .bind(...chunk, now)
          .all<{ key: string }>();
        for (const row of res.results) found.add(row.key);
      }
      return found;
    }
    const now = Date.now();
    for (const raw of rawKeys) {
      const hit = memoryStore.get(seenKey(raw));
      if (hit && (hit.expiresAt === null || hit.expiresAt > now)) found.add(raw);
    }
    return found;
  }

  async function rawListValues(prefix: string, limit: number): Promise<string[]> {
    const keys = await rawListKeys(prefix, limit);
    const values: string[] = [];
    for (const key of keys) {
      const raw = await rawGet(key);
      if (raw !== null) values.push(raw);
    }
    return values;
  }

  // ── Users (normalized tables: users + user_keywords) ─────────────────────

  interface UserRow {
    user_id: number;
    paused: number;
    last_force_fetch_at: number | null;
    created_at: string;
    updated_at: string;
  }

  function rowToUser(row: UserRow, keywords: string[]): UserRecord {
    return {
      userId: row.user_id,
      keywords,
      paused: row.paused === 1,
      lastForceFetchAt: row.last_force_fetch_at ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async function fetchKeywords(userId: number): Promise<string[]> {
    const res = await db!
      .prepare("SELECT keyword FROM user_keywords WHERE user_id = ? ORDER BY id")
      .bind(userId)
      .all<{ keyword: string }>();
    return res.results.map((r) => r.keyword);
  }

  async function getUser(userId: number): Promise<UserRecord> {
    if (db) {
      const row = await db
        .prepare("SELECT user_id, paused, last_force_fetch_at, created_at, updated_at FROM users WHERE user_id = ?")
        .bind(userId)
        .first<UserRow>();
      if (!row) return blankUser(userId);
      return rowToUser(row, await fetchKeywords(userId));
    }
    return memoryUsers.get(userId) ?? blankUser(userId);
  }

  async function saveUser(user: UserRecord): Promise<UserRecord> {
    const saved = { ...user, updatedAt: new Date().toISOString() };
    if (db) {
      // Atomic full replace: user row + its keyword rows in one batch.
      const stmts = [
        db
          .prepare(
            "INSERT INTO users (user_id, paused, last_force_fetch_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?) " +
              "ON CONFLICT(user_id) DO UPDATE SET paused = excluded.paused, last_force_fetch_at = excluded.last_force_fetch_at, updated_at = excluded.updated_at",
          )
          .bind(saved.userId, saved.paused ? 1 : 0, saved.lastForceFetchAt ?? null, saved.createdAt, saved.updatedAt),
        db.prepare("DELETE FROM user_keywords WHERE user_id = ?").bind(saved.userId),
        ...saved.keywords.map((keyword) =>
          db.prepare("INSERT OR IGNORE INTO user_keywords (user_id, keyword) VALUES (?, ?)").bind(saved.userId, keyword),
        ),
      ];
      await db.batch(stmts);
    } else memoryUsers.set(user.userId, saved);
    return saved;
  }

  async function ensureUser(userId: number): Promise<UserRecord> {
    if (db) {
      const blank = blankUser(userId);
      await db
        .prepare("INSERT OR IGNORE INTO users (user_id, paused, last_force_fetch_at, created_at, updated_at) VALUES (?, 0, NULL, ?, ?)")
        .bind(userId, blank.createdAt, blank.updatedAt)
        .run();
      return getUser(userId);
    }
    const existing = memoryUsers.get(userId);
    if (existing) return existing;
    return saveUser(blankUser(userId));
  }

  /** Stamp the user's force-fetch time (after the per-user cooldown check). */
  async function touchForceFetch(userId: number): Promise<UserRecord> {
    await ensureUser(userId);
    if (db) {
      await db
        .prepare("UPDATE users SET last_force_fetch_at = ?, updated_at = ? WHERE user_id = ?")
        .bind(Date.now(), new Date().toISOString(), userId)
        .run();
      return getUser(userId);
    }
    const user = memoryUsers.get(userId)!;
    user.lastForceFetchAt = Date.now();
    return saveUser(user);
  }

  async function addKeyword(userId: number, raw: string): Promise<AddKeywordResult> {
    const user = await ensureUser(userId);
    const keyword = normalizeKeyword(raw);
    if (!keyword) return { ok: false, reason: "empty", user };
    if (keyword.length > 50) return { ok: false, reason: "too-long", user };
    if (user.keywords.includes(keyword)) return { ok: false, reason: "duplicate", user };
    if (user.keywords.length >= MAX_KEYWORDS) return { ok: false, reason: "limit", user };
    if (db) {
      // Atomic insert guarded by duplicate + limit checks in SQL itself.
      const res = await db
        .prepare(
          "INSERT INTO user_keywords (user_id, keyword) SELECT ?, ? " +
            "WHERE NOT EXISTS (SELECT 1 FROM user_keywords WHERE user_id = ? AND keyword = ?) " +
            "AND (SELECT COUNT(*) FROM user_keywords WHERE user_id = ?) < ?",
        )
        .bind(userId, keyword, userId, keyword, userId, MAX_KEYWORDS)
        .run();
      const fresh = await getUser(userId);
      if ((res.meta?.changes ?? 0) > 0) {
        await db
          .prepare("UPDATE users SET updated_at = ? WHERE user_id = ?")
          .bind(new Date().toISOString(), userId)
          .run();
        return { ok: true, user: fresh };
      }
      return {
        ok: false,
        reason: fresh.keywords.includes(keyword) ? "duplicate" : "limit",
        user: fresh,
      };
    }
    user.keywords.push(keyword);
    return { ok: true, user: await saveUser(user) };
  }

  async function removeKeyword(userId: number, raw: string): Promise<UserRecord> {
    const keyword = normalizeKeyword(raw);
    await ensureUser(userId);
    if (db) {
      await db.batch([
        db.prepare("DELETE FROM user_keywords WHERE user_id = ? AND keyword = ?").bind(userId, keyword),
        db.prepare("UPDATE users SET updated_at = ? WHERE user_id = ?").bind(new Date().toISOString(), userId),
      ]);
      return getUser(userId);
    }
    const user = memoryUsers.get(userId)!;
    user.keywords = user.keywords.filter((k) => k !== keyword);
    return saveUser(user);
  }

  async function setPaused(userId: number, paused: boolean): Promise<UserRecord> {
    await ensureUser(userId);
    if (db) {
      await db
        .prepare("UPDATE users SET paused = ?, updated_at = ? WHERE user_id = ?")
        .bind(paused ? 1 : 0, new Date().toISOString(), userId)
        .run();
      return getUser(userId);
    }
    const user = memoryUsers.get(userId)!;
    user.paused = paused;
    return saveUser(user);
  }

  /** Assemble UserRecords from user rows + all their keyword rows (2 queries). */
  async function assembleUsers(rows: UserRow[]): Promise<UserRecord[]> {
    const kwRes = await db!
      .prepare("SELECT user_id, keyword FROM user_keywords ORDER BY id")
      .all<{ user_id: number; keyword: string }>();
    const byUser = new Map<number, string[]>();
    for (const r of kwRes.results) {
      const list = byUser.get(r.user_id) ?? [];
      list.push(r.keyword);
      byUser.set(r.user_id, list);
    }
    return rows.map((row) => rowToUser(row, byUser.get(row.user_id) ?? []));
  }

  async function listUsers(): Promise<UserRecord[]> {
    if (!db) return [...memoryUsers.values()];
    const res = await db
      .prepare("SELECT user_id, paused, last_force_fetch_at, created_at, updated_at FROM users ORDER BY user_id")
      .all<UserRow>();
    return assembleUsers(res.results);
  }

  /** Active, non-paused users who actually have keywords — the poller's match set. */
  async function listMatchableUsers(): Promise<UserRecord[]> {
    if (!db) return [...memoryUsers.values()].filter((u) => !u.paused && u.keywords.length > 0);
    const res = await db
      .prepare(
        "SELECT u.user_id, u.paused, u.last_force_fetch_at, u.created_at, u.updated_at FROM users u " +
          "WHERE u.paused = 0 AND EXISTS (SELECT 1 FROM user_keywords k WHERE k.user_id = u.user_id) ORDER BY u.user_id",
      )
      .all<UserRow>();
    return assembleUsers(res.results);
  }

  // ── Dedupe ───────────────────────────────────────────────────────────────

  async function hasSeen(key: string): Promise<boolean> {
    if (db) {
      const row = await db
        .prepare("SELECT key FROM seen_keys WHERE key = ? AND expires_at > ?")
        .bind(key, Date.now())
        .first<{ key: string }>();
      return row !== null;
    }
    return (await rawGet(seenKey(key))) !== null;
  }

  async function markSeen(key: string): Promise<void> {
    if (db) {
      await db
        .prepare(
          "INSERT INTO seen_keys (key, expires_at) VALUES (?, ?) " +
            "ON CONFLICT(key) DO UPDATE SET expires_at = excluded.expires_at",
        )
        .bind(key, Date.now() + SEEN_TTL_SECONDS * 1000)
        .run();
      return;
    }
    await rawPut(seenKey(key), "1", SEEN_TTL_SECONDS);
  }

  // ── Job archive ──────────────────────────────────────────────────────────

  interface JobRow {
    url_hash: string;
    source: string;
    item_id: string;
    title: string;
    summary: string;
    url: string;
    budget: string | null;
    category: string | null;
    company: string | null;
    location: string | null;
    published_at: string | null;
    expires_at: string | null;
    last_seen_at: number | null;
  }

  const JOB_SELECT =
    "SELECT url_hash, source, item_id, title, summary, url, budget, category, company, location, published_at, expires_at, last_seen_at FROM jobs";

  function rowToJob(row: JobRow, tags: string[]): JobItem {
    return {
      id: row.item_id,
      title: row.title,
      summary: row.summary,
      url: row.url,
      budget: row.budget ?? undefined,
      source: row.source,
      publishedAt: row.published_at ?? undefined,
      expiresAt: row.expires_at ?? undefined,
      company: row.company ?? undefined,
      location: row.location ?? undefined,
      category: row.category ?? undefined,
      tags: tags.length ? tags : undefined,
      lastSeenAt: row.last_seen_at ?? undefined,
    };
  }

  async function fetchAllTags(): Promise<Map<string, string[]>> {
    const res = await db!
      .prepare("SELECT url_hash, tag FROM job_tags ORDER BY rowid")
      .all<{ url_hash: string; tag: string }>();
    const byHash = new Map<string, string[]>();
    for (const r of res.results) {
      const list = byHash.get(r.url_hash) ?? [];
      list.push(r.tag);
      byHash.set(r.url_hash, list);
    }
    return byHash;
  }

  function jobUpsertStmt(urlHash: string, job: JobItem) {
    return db!
      .prepare(
        "INSERT INTO jobs (url_hash, source, item_id, title, summary, url, budget, category, company, location, published_at, expires_at, created_at, last_seen_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(url_hash) DO UPDATE SET source = excluded.source, item_id = excluded.item_id, " +
          "title = excluded.title, summary = excluded.summary, url = excluded.url, budget = excluded.budget, " +
          "category = excluded.category, company = excluded.company, location = excluded.location, " +
          "published_at = excluded.published_at, expires_at = excluded.expires_at, last_seen_at = excluded.last_seen_at",
      )
      .bind(
        urlHash, job.source, job.id, job.title, job.summary, job.url,
        job.budget ?? null, job.category ?? null, job.company ?? null, job.location ?? null,
        job.publishedAt ?? null, job.expiresAt ?? null,
        job.publishedAt ?? new Date().toISOString(), Date.now(),
      );
  }

  function jobTagStmts(urlHash: string, job: JobItem) {
    return (job.tags ?? []).map((tag) =>
      db!.prepare("INSERT OR IGNORE INTO job_tags (url_hash, tag) VALUES (?, ?)").bind(urlHash, tag),
    );
  }

  /** Archive a seen job so /watch & /found can surface it later. */
  async function saveJob(urlHash: string, job: JobItem): Promise<void> {
    if (db) {
      await db.batch([
        jobUpsertStmt(urlHash, job),
        db.prepare("DELETE FROM job_tags WHERE url_hash = ?").bind(urlHash),
        ...jobTagStmts(urlHash, job),
      ]);
      return;
    }
    await rawPut(jobArchiveKey(urlHash), JSON.stringify(job), JOB_ARCHIVE_TTL_SECONDS);
  }

  /**
   * Batched dedupe+archive write for a whole feedload: per job, its seen
   * keys plus the archive row (+tags), flushed via db.batch() in chunks of 25.
   */
  async function writeSeenAndJobs(
    items: { seenKeys: string[]; urlHash: string; job: JobItem }[],
  ): Promise<void> {
    if (db) {
      const seenExpiry = Date.now() + SEEN_TTL_SECONDS * 1000;
      const stmts: ReturnType<typeof jobUpsertStmt>[] = [];
      for (const { seenKeys, urlHash, job } of items) {
        for (const k of seenKeys) {
          stmts.push(
            db
              .prepare(
                "INSERT INTO seen_keys (key, expires_at) VALUES (?, ?) " +
                  "ON CONFLICT(key) DO UPDATE SET expires_at = excluded.expires_at",
              )
              .bind(k, seenExpiry) as ReturnType<typeof jobUpsertStmt>,
          );
        }
        stmts.push(jobUpsertStmt(urlHash, job));
        stmts.push(
          db.prepare("DELETE FROM job_tags WHERE url_hash = ?").bind(urlHash) as ReturnType<typeof jobUpsertStmt>,
        );
        stmts.push(...(jobTagStmts(urlHash, job) as ReturnType<typeof jobUpsertStmt>[]));
      }
      for (let i = 0; i < stmts.length; i += 25) {
        await db.batch(stmts.slice(i, i + 25));
      }
      return;
    }
    const writes: StoreWrite[] = [];
    for (const { seenKeys, urlHash, job } of items) {
      for (const k of seenKeys) {
        writes.push({ key: seenKey(k), value: "1", ttlSeconds: SEEN_TTL_SECONDS });
      }
      writes.push({
        key: jobArchiveKey(urlHash),
        value: JSON.stringify(job),
        ttlSeconds: JOB_ARCHIVE_TTL_SECONDS,
      });
    }
    await batchWrite(writes);
  }

  /**
   * Atomic claim + persist for a feedload, in batched transactions:
   * per job — seen_keys inserts, INSERT OR IGNORE into jobs (the claim;
   * meta.changes = 1 only for the run that inserted the row), conditional
   * tag replacement, last_seen_at touch, and pending-delivery inserts
   * (only executed when this batch actually claimed the job, via the
   * claim_token EXISTS guard). Returns the set of claimed urlHashes.
   * Concurrent runs therefore cannot both claim and alert the same job.
   */
  async function claimAndPersist(
    items: {
      job: JobItem;
      urlHash: string;
      seenKeys: string[];
      pairs: { userId: number; keyword: string }[];
    }[],
  ): Promise<Set<string>> {
    const claimed = new Set<string>();
    if (items.length === 0) return claimed;
    const nowMs = Date.now();
    const nowISO = new Date(nowMs).toISOString();
    const seenExpiry = nowMs + SEEN_TTL_SECONDS * 1000;

    if (!db) {
      for (const { job, urlHash, seenKeys, pairs } of items) {
        const seenHit = seenKeys.some((k) => {
          const hit = memoryStore.get(seenKey(k));
          return hit && (hit.expiresAt === null || hit.expiresAt > nowMs);
        });
        if (seenHit || memoryJobs.has(urlHash) || memoryStore.has(jobArchiveKey(urlHash))) {
          const existing = memoryJobs.get(urlHash);
          if (existing) existing.lastSeenAt = nowMs;
          continue;
        }
        claimed.add(urlHash);
        for (const k of seenKeys) memoryStore.set(seenKey(k), { value: "1", expiresAt: seenExpiry });
        const stored = { ...job, lastSeenAt: nowMs };
        memoryJobs.set(urlHash, stored);
        memoryStore.set(jobArchiveKey(urlHash), { value: JSON.stringify(stored), expiresAt: nowMs + JOB_ARCHIVE_TTL_SECONDS * 1000 });
        for (const p of pairs) {
          memoryPendingDeliveries.set(`${p.userId}:${urlHash}`, { userId: p.userId, urlHash, keyword: p.keyword });
        }
      }
      return claimed;
    }

    const token = crypto.randomUUID();
    type Stmt = ReturnType<typeof jobUpsertStmt>;
    let stmts: Stmt[] = [];
    let jobStmtIdx = new Map<number, string>();
    const flush = async () => {
      if (stmts.length === 0) return;
      const results = await db!.batch(stmts);
      results.forEach((r, i) => {
        const h = jobStmtIdx.get(i);
        if (h && (r.meta?.changes ?? 0) > 0) claimed.add(h);
      });
      stmts = [];
      jobStmtIdx = new Map();
    };

    for (const { job, urlHash, seenKeys, pairs } of items) {
      const group: Stmt[] = [];
      for (const k of seenKeys) {
        group.push(
          db!
            .prepare(
              "INSERT INTO seen_keys (key, expires_at) VALUES (?, ?) " +
                "ON CONFLICT(key) DO UPDATE SET expires_at = excluded.expires_at WHERE seen_keys.expires_at < excluded.expires_at",
            )
            .bind(k, seenExpiry) as Stmt,
        );
      }
      const jobStmtPos = group.length;
      group.push(
        db!
          .prepare(
            "INSERT OR IGNORE INTO jobs (url_hash, source, item_id, title, summary, url, budget, category, company, location, published_at, expires_at, created_at, last_seen_at, claim_token) " +
              "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .bind(
            urlHash, job.source, job.id, job.title, job.summary, job.url,
            job.budget ?? null, job.category ?? null, job.company ?? null, job.location ?? null,
            job.publishedAt ?? null, job.expiresAt ?? null, nowISO, nowMs, token,
          ) as Stmt,
      );
      group.push(
        db!
          .prepare("DELETE FROM job_tags WHERE url_hash = ? AND EXISTS (SELECT 1 FROM jobs WHERE url_hash = ? AND claim_token = ?)")
          .bind(urlHash, urlHash, token) as Stmt,
      );
      for (const tag of job.tags ?? []) {
        group.push(
          db!
            .prepare(
              "INSERT OR IGNORE INTO job_tags (url_hash, tag) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM jobs WHERE url_hash = ? AND claim_token = ?)",
            )
            .bind(urlHash, tag, urlHash, token) as Stmt,
        );
      }
      group.push(
        db!.prepare("UPDATE jobs SET last_seen_at = ? WHERE url_hash = ?").bind(nowMs, urlHash) as Stmt,
      );
      for (const p of pairs) {
        group.push(
          db!
            .prepare(
              "INSERT OR IGNORE INTO deliveries (user_id, url_hash, sent_at, status, keyword) " +
                "SELECT ?, ?, ?, 'pending', ? WHERE EXISTS (SELECT 1 FROM jobs WHERE url_hash = ? AND claim_token = ?)",
            )
            .bind(p.userId, urlHash, nowMs, p.keyword, urlHash, token) as Stmt,
        );
      }
      if (stmts.length > 0 && stmts.length + group.length > 25) await flush();
      jobStmtIdx.set(stmts.length + jobStmtPos, urlHash);
      stmts.push(...group);
    }
    await flush();
    return claimed;
  }

  /** Pending deliveries left by a crashed/interrupted run (for recovery). */
  async function getPendingDeliveries(): Promise<{ userId: number; urlHash: string; keyword: string }[]> {
    if (db) {
      const res = await db
        .prepare("SELECT user_id, url_hash, keyword FROM deliveries WHERE status = 'pending' LIMIT 100")
        .all<{ user_id: number; url_hash: string; keyword: string | null }>();
      return res.results.map((r) => ({ userId: r.user_id, urlHash: r.url_hash, keyword: r.keyword ?? "" }));
    }
    return [...memoryPendingDeliveries.values()];
  }

  async function getJobByHash(urlHash: string): Promise<JobItem | null> {
    if (db) {
      const row = await db.prepare(`${JOB_SELECT} WHERE url_hash = ?`).bind(urlHash).first<JobRow>();
      if (!row) return null;
      const tagsRes = await db
        .prepare("SELECT tag FROM job_tags WHERE url_hash = ? ORDER BY rowid")
        .bind(urlHash)
        .all<{ tag: string }>();
      return rowToJob(row, tagsRes.results.map((r) => r.tag));
    }
    const hit = memoryJobs.get(urlHash);
    if (hit) return hit;
    const raw = await rawGet(jobArchiveKey(urlHash));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as JobItem;
    } catch {
      return null;
    }
  }

  /** Mark one delivery sent (called immediately after each successful send). */
  async function markDeliverySent(userId: number, urlHash: string): Promise<void> {
    if (db) {
      await db
        .prepare("UPDATE deliveries SET status = 'sent', sent_at = ? WHERE user_id = ? AND url_hash = ?")
        .bind(Date.now(), userId, urlHash)
        .run();
      return;
    }
    memoryPendingDeliveries.delete(`${userId}:${urlHash}`);
    memoryDeliveries.add(`${userId}:${urlHash}`);
  }

  async function listJobs(limit = 1000): Promise<JobItem[]> {
    if (db) {
      const res = await db.prepare(`${JOB_SELECT} ORDER BY published_at DESC LIMIT ?`).bind(limit).all<JobRow>();
      const tags = await fetchAllTags();
      return res.results.map((row) => rowToJob(row, tags.get(row.url_hash) ?? []));
    }
    const jobs: JobItem[] = [];
    for (const raw of await rawListValues("job:", limit)) {
      try {
        jobs.push(JSON.parse(raw) as JobItem);
      } catch {
        // skip corrupt record
      }
    }
    return jobs;
  }

  /**
   * SQL pre-filter for keyword search: candidate jobs whose title, summary,
   * category, or any tag matches (case-insensitive LIKE; multi-word keywords
   * become %-separated patterns so they also match hyphenated tags). Exact
   * tier/status filtering still happens in JS (matcher.searchJobs).
   */
  async function findJobsByKeywords(keywords: string[]): Promise<JobItem[]> {
    if (!db) return listJobs(10_000);
    const patterns = keywords
      .map((k) => normalizeKeyword(k))
      .filter(Boolean)
      .map((k) => `%${k.split(" ").join("%")}%`);
    if (patterns.length === 0) return [];
    const conditions = patterns
      .map(
        () =>
          "(lower(title) LIKE ? OR lower(summary) LIKE ? OR lower(COALESCE(category,'')) LIKE ? " +
          "OR EXISTS (SELECT 1 FROM job_tags t WHERE t.url_hash = jobs.url_hash AND lower(t.tag) LIKE ?))",
      )
      .join(" OR ");
    const res = await db
      .prepare(`${JOB_SELECT} WHERE ${conditions} ORDER BY published_at DESC LIMIT 1000`)
      .bind(...patterns.flatMap((p) => [p, p, p, p]))
      .all<JobRow>();
    const tags = await fetchAllTags();
    return res.results.map((row) => rowToJob(row, tags.get(row.url_hash) ?? []));
  }

  /** Which of these URL hashes already have a row in the jobs archive? */
  async function findExistingJobHashes(urlHashes: string[]): Promise<Set<string>> {
    const found = new Set<string>();
    if (urlHashes.length === 0) return found;
    if (db) {
      for (let i = 0; i < urlHashes.length; i += 90) {
        const chunk = [...new Set(urlHashes.slice(i, i + 90))];
        const placeholders = chunk.map(() => "?").join(", ");
        const res = await db
          .prepare(`SELECT url_hash FROM jobs WHERE url_hash IN (${placeholders})`)
          .bind(...chunk)
          .all<{ url_hash: string }>();
        for (const r of res.results) found.add(r.url_hash);
      }
      return found;
    }
    for (const h of urlHashes) {
      if (memoryJobs.has(h) || memoryStore.has(jobArchiveKey(h))) found.add(h);
    }
    return found;
  }

  /** Which of these jobs were already delivered to this user? */
  async function filterDelivered(userId: number, urlHashes: string[]): Promise<Set<string>> {
    const found = new Set<string>();
    if (urlHashes.length === 0) return found;
    if (db) {
      for (let i = 0; i < urlHashes.length; i += 90) {
        const chunk = [...new Set(urlHashes.slice(i, i + 90))];
        const placeholders = chunk.map(() => "?").join(", ");
        const res = await db
          .prepare(`SELECT url_hash FROM deliveries WHERE user_id = ? AND url_hash IN (${placeholders}) AND status = 'sent'`)
          .bind(userId, ...chunk)
          .all<{ url_hash: string }>();
        for (const r of res.results) found.add(r.url_hash);
      }
      return found;
    }
    for (const h of urlHashes) {
      if (memoryDeliveries.has(`${userId}:${h}`)) found.add(h);
    }
    return found;
  }

  /** Record successful sends (batched; one deliveries row per user+job). */
  async function recordDeliveries(entries: { userId: number; urlHash: string }[]): Promise<void> {
    if (entries.length === 0) return;
    if (db) {
      const now = Date.now();
      const unique = [...new Map(entries.map((e) => [`${e.userId}:${e.urlHash}`, e])).values()];
      for (let i = 0; i < unique.length; i += 100) {
        const chunk = unique.slice(i, i + 100);
        await db.batch(
          chunk.map((e) =>
            db!
              .prepare("INSERT OR IGNORE INTO deliveries (user_id, url_hash, sent_at, status) VALUES (?, ?, ?, 'sent')")
              .bind(e.userId, e.urlHash, now),
          ),
        );
      }
      return;
    }
    for (const e of entries) memoryDeliveries.add(`${e.userId}:${e.urlHash}`);
  }

  /** Retention: delete archived jobs older than JOB_RETENTION_DAYS (by listed date). */
  async function pruneOldJobs(retentionDays = JOB_RETENTION_DAYS): Promise<number> {
    const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
    const isOld = (createdAt?: string | null, publishedAt?: string | null, lastSeenAt?: number | null) => {
      const t = lastSeenAt ?? parseJobDate(createdAt ?? undefined) ?? parseJobDate(publishedAt ?? undefined);
      return t !== null && t < cutoff;
    };
    if (db) {
      const res = await db
        .prepare("SELECT url_hash, created_at, published_at, last_seen_at FROM jobs")
        .all<{ url_hash: string; created_at: string | null; published_at: string | null; last_seen_at: number | null }>();
      const stale = res.results.filter((r) => isOld(r.created_at, r.published_at, r.last_seen_at)).map((r) => r.url_hash);
      for (let i = 0; i < stale.length; i += 100) {
        const chunk = stale.slice(i, i + 100);
        await db.batch(
          chunk.flatMap((h) => [
            db!.prepare("DELETE FROM job_tags WHERE url_hash = ?").bind(h),
            db!.prepare("DELETE FROM deliveries WHERE url_hash = ?").bind(h),
            db!.prepare("DELETE FROM jobs WHERE url_hash = ?").bind(h),
          ]),
        );
      }
      return stale.length;
    }
    let removed = 0;
    for (const [key, hit] of [...memoryStore.entries()]) {
      if (!key.startsWith("job:")) continue;
      try {
        const job = JSON.parse(hit.value) as JobItem;
        if (isOld(job.publishedAt, job.publishedAt, job.lastSeenAt)) {
          memoryStore.delete(key);
          memoryJobs.delete(key.slice(4));
          removed++;
        }
      } catch {
        // skip corrupt record
      }
    }
    for (const [hash, job] of [...memoryJobs.entries()]) {
      if (!memoryStore.has(jobArchiveKey(hash)) && isOld(job.publishedAt, job.publishedAt, job.lastSeenAt)) {
        memoryJobs.delete(hash);
        removed++;
      }
    }
    return removed;
  }

  // Canonical URL hash helper for callers that need the jobs-table key.
  async function urlHashOf(url: string): Promise<string> {
    return sha256Hex(canonicalizeUrl(url));
  }

  // ── Paginated search tokens ──────────────────────────────────────────────

  /**
   * Short token (for callback_data, ≤64 bytes) remembering which keywords a
   * paginated job search covers. Expires after 1 hour.
   */
  async function saveSearch(userId: number, keywords: string[]): Promise<string> {
    const token = (await sha256Hex(`${userId}:${keywords.join(",")}:${Date.now()}`)).slice(0, 16);
    await rawPut(searchKey(token), JSON.stringify(keywords), SEARCH_TOKEN_TTL_SECONDS);
    return token;
  }

  async function getSearch(token: string): Promise<string[] | null> {
    const raw = await rawGet(searchKey(token));
    if (!raw) return null;
    try {
      return JSON.parse(raw) as string[];
    } catch {
      return null;
    }
  }

  // ── Feed state ───────────────────────────────────────────────────────────

  async function getFeedState(urlHash: string): Promise<FeedState> {
    const raw = await rawGet(feedStateKey(urlHash));
    if (raw) {
      try {
        return JSON.parse(raw) as FeedState;
      } catch {
        return {};
      }
    }
    return {};
  }

  async function saveFeedState(urlHash: string, state: FeedState): Promise<void> {
    await rawPut(feedStateKey(urlHash), JSON.stringify(state));
  }

  /** Bulk-load feed states by urlHash (one IN query per ≤90 keys). */
  async function getFeedStates(urlHashes: string[]): Promise<Map<string, FeedState>> {
    const out = new Map<string, FeedState>();
    if (urlHashes.length === 0) return out;
    if (db) {
      for (let i = 0; i < urlHashes.length; i += 90) {
        const chunk = [...new Set(urlHashes.slice(i, i + 90))];
        const placeholders = chunk.map(() => "?").join(", ");
        const res = await db
          .prepare(`SELECT key, value FROM store WHERE key IN (${placeholders})`)
          .bind(...chunk.map(feedStateKey))
          .all<{ key: string; value: string }>();
        for (const r of res.results) {
          try {
            out.set(r.key.slice("feedstate:".length), JSON.parse(r.value) as FeedState);
          } catch {
            // skip corrupt record
          }
        }
      }
      return out;
    }
    for (const h of urlHashes) {
      const raw = await rawGet(feedStateKey(h));
      if (raw) {
        try {
          out.set(h, JSON.parse(raw) as FeedState);
        } catch {
          // skip corrupt record
        }
      }
    }
    return out;
  }

  /** Bulk-save feed states in one batched write. */
  async function saveFeedStates(entries: { urlHash: string; state: FeedState }[]): Promise<void> {
    if (entries.length === 0) return;
    await batchWrite(
      entries.map((e) => ({ key: feedStateKey(e.urlHash), value: JSON.stringify(e.state) })),
    );
  }

  return {
    getUser, saveUser, ensureUser, addKeyword, removeKeyword, setPaused, listUsers, listMatchableUsers,
    hasSeen, markSeen, saveJob, listJobs, findJobsByKeywords, saveSearch, getSearch,
    getFeedState, saveFeedState, touchForceFetch, filterSeen, batchWrite, writeSeenAndJobs,
    findExistingJobHashes, filterDelivered, recordDeliveries, pruneOldJobs, urlHashOf,
    claimAndPersist, getPendingDeliveries, getJobByHash, markDeliverySent,
    getFeedStates, saveFeedStates,
  };
}

export type Storage = ReturnType<typeof createStorage>;

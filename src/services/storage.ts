import {
  FORCE_FETCH_USER_COOLDOWN_SECONDS,
  JOB_ARCHIVE_TTL_SECONDS,
  MAX_KEYWORDS,
  SEARCH_TOKEN_TTL_SECONDS,
  SEEN_TTL_SECONDS,
} from "../utils/constants";
import { normalizeKeyword, sha256Hex } from "./matcher";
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

  async function rawListValues(prefix: string, limit: number): Promise<string[]> {
    const keys = await rawListKeys(prefix, limit);
    const values: string[] = [];
    for (const key of keys) {
      const raw = await rawGet(key);
      if (raw !== null) values.push(raw);
    }
    return values;
  }

  // ── Users ────────────────────────────────────────────────────────────────

  async function getUser(userId: number): Promise<UserRecord> {
    if (db) {
      const raw = await rawGet(userKey(userId));
      if (raw) {
        try {
          return JSON.parse(raw) as UserRecord;
        } catch {
          return blankUser(userId);
        }
      }
      return blankUser(userId);
    }
    return memoryUsers.get(userId) ?? blankUser(userId);
  }

  async function saveUser(user: UserRecord): Promise<UserRecord> {
    const saved = { ...user, updatedAt: new Date().toISOString() };
    if (db) await rawPut(userKey(user.userId), JSON.stringify(saved));
    else memoryUsers.set(user.userId, saved);
    return saved;
  }

  async function ensureUser(userId: number): Promise<UserRecord> {
    const existing = db ? await rawGet(userKey(userId)) : memoryUsers.get(userId);
    if (existing) return getUser(userId);
    return saveUser(blankUser(userId));
  }

  /** Stamp the user's force-fetch time (after the per-user cooldown check). */
  async function touchForceFetch(userId: number): Promise<UserRecord> {
    const user = await ensureUser(userId);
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
    user.keywords.push(keyword);
    return { ok: true, user: await saveUser(user) };
  }

  async function removeKeyword(userId: number, raw: string): Promise<UserRecord> {
    const user = await ensureUser(userId);
    const keyword = normalizeKeyword(raw);
    user.keywords = user.keywords.filter((k) => k !== keyword);
    return saveUser(user);
  }

  async function setPaused(userId: number, paused: boolean): Promise<UserRecord> {
    const user = await ensureUser(userId);
    user.paused = paused;
    return saveUser(user);
  }

  async function listUsers(): Promise<UserRecord[]> {
    if (!db) return [...memoryUsers.values()];
    const users: UserRecord[] = [];
    for (const raw of await rawListValues("user:", 10_000)) {
      try {
        users.push(JSON.parse(raw) as UserRecord);
      } catch {
        // skip corrupt record
      }
    }
    return users;
  }

  // ── Dedupe ───────────────────────────────────────────────────────────────

  async function hasSeen(key: string): Promise<boolean> {
    return (await rawGet(seenKey(key))) !== null;
  }

  async function markSeen(key: string): Promise<void> {
    await rawPut(seenKey(key), "1", SEEN_TTL_SECONDS);
  }

  // ── Job archive ──────────────────────────────────────────────────────────

  /** Archive a seen job so /watch & /found can surface it later (30-day TTL). */
  async function saveJob(urlHash: string, job: JobItem): Promise<void> {
    await rawPut(jobArchiveKey(urlHash), JSON.stringify(job), JOB_ARCHIVE_TTL_SECONDS);
  }

  async function listJobs(limit = 1000): Promise<JobItem[]> {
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

  return {
    getUser, saveUser, ensureUser, addKeyword, removeKeyword, setPaused, listUsers,
    hasSeen, markSeen, saveJob, listJobs, saveSearch, getSearch,
    getFeedState, saveFeedState, touchForceFetch,
  };
}

export type Storage = ReturnType<typeof createStorage>;

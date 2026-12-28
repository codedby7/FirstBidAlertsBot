import {
  JOB_ARCHIVE_TTL_SECONDS,
  MAX_KEYWORDS,
  SEARCH_TOKEN_TTL_SECONDS,
  SEEN_TTL_SECONDS,
} from "../utils/constants";
import { normalizeKeyword, sha256Hex } from "./matcher";
import type { JobItem } from "./feeds";

// Framework-agnostic storage (no grammY/Hono imports).
// Uses the KV binding when configured; falls back to an in-isolate in-memory
// store so local dev/tests without KV still work (data lost on restart).

export interface UserRecord {
  userId: number;
  keywords: string[];
  paused: boolean;
  createdAt: string;
  updatedAt: string;
}

export type AddKeywordResult =
  | { ok: true; user: UserRecord }
  | { ok: false; reason: "limit" | "duplicate" | "empty" | "too-long"; user: UserRecord };

const memoryUsers = new Map<number, UserRecord>();
const memorySeen = new Set<string>();
const memoryJobs = new Map<string, JobItem>();
const memorySearches = new Map<string, string[]>();
const memoryFeedStates = new Map<string, FeedState>();

/** Per-feed fetch state: HTTP validators for conditional GET + poll timing. */
export interface FeedState {
  etag?: string;
  lastModified?: string;
  /** Epoch ms of the last poll attempt for this feed. */
  lastPolledAt?: number;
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

export function createStorage(env: CloudflareBindings) {
  const kv = (env as { KV?: KVNamespace }).KV;

  async function getUser(userId: number): Promise<UserRecord> {
    if (kv) {
      const raw = await kv.get(userKey(userId));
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
    if (kv) await kv.put(userKey(user.userId), JSON.stringify(saved));
    else memoryUsers.set(user.userId, saved);
    return saved;
  }

  async function ensureUser(userId: number): Promise<UserRecord> {
    const existing = kv
      ? await kv.get(userKey(userId))
      : memoryUsers.get(userId);
    if (existing) return getUser(userId);
    return saveUser(blankUser(userId));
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
    if (!kv) return [...memoryUsers.values()];
    const users: UserRecord[] = [];
    let cursor: string | undefined;
    do {
      const page = await kv.list({ prefix: "user:", cursor });
      for (const { name } of page.keys) {
        const raw = await kv.get(name);
        if (raw) {
          try {
            users.push(JSON.parse(raw) as UserRecord);
          } catch {
            // skip corrupt record
          }
        }
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    return users;
  }

  async function hasSeen(key: string): Promise<boolean> {
    return kv ? (await kv.get(seenKey(key))) !== null : memorySeen.has(key);
  }

  async function markSeen(key: string): Promise<void> {
    if (kv) await kv.put(seenKey(key), "1", { expirationTtl: SEEN_TTL_SECONDS });
    else memorySeen.add(key);
  }

  /** Archive a seen job so /watch & /found can surface it later (30-day TTL). */
  async function saveJob(urlHash: string, job: JobItem): Promise<void> {
    if (kv) await kv.put(jobArchiveKey(urlHash), JSON.stringify(job), { expirationTtl: JOB_ARCHIVE_TTL_SECONDS });
    else memoryJobs.set(urlHash, job);
  }

  async function listJobs(limit = 1000): Promise<JobItem[]> {
    if (!kv) return [...memoryJobs.values()].slice(0, limit);
    const jobs: JobItem[] = [];
    let cursor: string | undefined;
    do {
      const page = await kv.list({ prefix: "job:", cursor });
      for (const { name } of page.keys) {
        if (jobs.length >= limit) return jobs;
        const raw = await kv.get(name);
        if (raw) {
          try {
            jobs.push(JSON.parse(raw) as JobItem);
          } catch {
            // skip corrupt record
          }
        }
      }
      cursor = page.list_complete ? undefined : page.cursor;
    } while (cursor);
    return jobs;
  }

  /**
   * Short token (for callback_data, ≤64 bytes) remembering which keywords a
   * paginated job search covers. Expires after 1 hour.
   */
  async function saveSearch(userId: number, keywords: string[]): Promise<string> {
    const token = (await sha256Hex(`${userId}:${keywords.join(",")}:${Date.now()}`)).slice(0, 16);
    const value = JSON.stringify(keywords);
    if (kv) await kv.put(searchKey(token), value, { expirationTtl: SEARCH_TOKEN_TTL_SECONDS });
    else memorySearches.set(token, keywords);
    return token;
  }

  async function getSearch(token: string): Promise<string[] | null> {
    if (kv) {
      const raw = await kv.get(searchKey(token));
      if (!raw) return null;
      try {
        return JSON.parse(raw) as string[];
      } catch {
        return null;
      }
    }
    return memorySearches.get(token) ?? null;
  }

  async function getFeedState(urlHash: string): Promise<FeedState> {
    if (kv) {
      const raw = await kv.get(feedStateKey(urlHash));
      if (raw) {
        try {
          return JSON.parse(raw) as FeedState;
        } catch {
          return {};
        }
      }
      return {};
    }
    return memoryFeedStates.get(urlHash) ?? {};
  }

  async function saveFeedState(urlHash: string, state: FeedState): Promise<void> {
    if (kv) await kv.put(feedStateKey(urlHash), JSON.stringify(state));
    else memoryFeedStates.set(urlHash, state);
  }

  return {
    getUser, saveUser, ensureUser, addKeyword, removeKeyword, setPaused, listUsers,
    hasSeen, markSeen, saveJob, listJobs, saveSearch, getSearch, getFeedState, saveFeedState,
  };
}

export type Storage = ReturnType<typeof createStorage>;

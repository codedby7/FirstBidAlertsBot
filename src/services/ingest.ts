import { GrammyError } from "grammy";
import { createBot } from "../bot";
import { jobAlertKeyboard } from "../bot/keyboards/main";
import { formatJobAlert } from "../utils/formatter";
import {
  DEFAULT_FEED_INTERVAL_MINUTES,
  fetchFeedWithState,
  getFeeds,
  type JobItem,
} from "./feeds";
import { findMatch, jobKey, jobStatus, sha256Hex } from "./matcher";
import { createStorage, FORCE_FETCH_USER_COOLDOWN_MS } from "./storage";
import { FORCE_FETCH_GLOBAL_GAP_SECONDS } from "../utils/constants";

export interface ProcessResult {
  duplicate: boolean;
  matched: number;
  sent: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function sendAlert(env: CloudflareBindings, chatId: number, job: JobItem, keyword: string): Promise<void> {
  const bot = createBot(env);
  const text = formatJobAlert(job, keyword);
  const replyMarkup = jobAlertKeyboard(job.url);
  try {
    await bot.api.sendMessage(chatId, text, { parse_mode: "HTML", reply_markup: replyMarkup });
  } catch (err) {
    // Telegram rate limit (429): wait retry_after (capped) and retry once.
    if (err instanceof GrammyError && err.error_code === 429) {
      const retryAfter = Math.min(err.parameters?.retry_after ?? 1, 5);
      console.warn(`Rate limited, retrying in ${retryAfter}s`);
      await sleep(retryAfter * 1000);
      await bot.api.sendMessage(chatId, text, { parse_mode: "HTML", reply_markup: replyMarkup });
      return;
    }
    throw err;
  }
}

export interface BatchProcessResult {
  duplicates: number;
  matched: number;
  sent: number;
}

/**
 * Batched dedupe → archive → match → send for a list of jobs (one feedload).
 * Cost regardless of feed size: ONE bulk dedupe query (chunked at 200 keys),
 * ONE batched write flush per 100 statements (D1 db.batch()), and the caller
 * supplies the user list (loaded once per poll, not once per job).
 * A failing recipient never aborts the remaining sends.
 */
export async function processJobsBatch(
  env: CloudflareBindings,
  storage: ReturnType<typeof createStorage>,
  jobs: JobItem[],
  users: Awaited<ReturnType<ReturnType<typeof createStorage>["listUsers"]>>,
): Promise<BatchProcessResult> {
  const result: BatchProcessResult = { duplicates: 0, matched: 0, sent: 0 };
  if (jobs.length === 0) return result;

  // Dedupe on both source+id and raw URL, so a job re-sent without an
  // explicit id (id falls back to URL) or via another feed is still caught.
  const items = await Promise.all(
    jobs.map(async (job) => {
      const urlHash = await sha256Hex(job.url);
      const seenKeys = [...new Set([await jobKey(job), urlHash])];
      return { job, urlHash, seenKeys };
    }),
  );

  const seen = await storage.filterSeen(items.flatMap((i) => i.seenKeys));
  const fresh: typeof items = [];
  for (const item of items) {
    if (item.seenKeys.some((k) => seen.has(k))) {
      result.duplicates++;
    } else {
      // Also dedupe repeats within this same batch.
      for (const k of item.seenKeys) seen.add(k);
      fresh.push(item);
    }
  }
  if (fresh.length === 0) return result;

  // Single batched write (seen keys + archive rows) before matching, so
  // concurrent runs can't double-send.
  await storage
    .writeSeenAndJobs(fresh.map(({ seenKeys, urlHash, job }) => ({ seenKeys, urlHash, job })))
    .catch((err) => console.error("Failed batched write:", err instanceof Error ? err.message : err));

  for (const { job } of fresh) {
    // Finished listings are archived (above) but never alerted.
    if (jobStatus(job) === "finished") continue;
    for (const user of users) {
      if (user.paused || user.keywords.length === 0) continue;
      const keyword = findMatch(job, user.keywords);
      if (!keyword) continue;
      result.matched++;
      try {
        await sendAlert(env, user.userId, job, keyword);
        result.sent++;
      } catch (err) {
        console.error(`Failed to alert user ${user.userId}:`, err instanceof Error ? err.message : err);
      }
    }
  }
  return result;
}

/** Single-job convenience wrapper (webhook ingestion). Semantics unchanged. */
export async function processJob(env: CloudflareBindings, job: JobItem): Promise<ProcessResult> {
  const storage = createStorage(env);
  const users = await storage.listMatchableUsers();
  const r = await processJobsBatch(env, storage, [job], users);
  return { duplicate: r.duplicates > 0, matched: r.matched, sent: r.sent };
}

export interface PollStats {
  feeds: number;
  items: number;
  matched: number;
  sent: number;
  duplicates: number;
  feedErrors: number;
  /** Feeds skipped because their poll interval had not elapsed. */
  skippedInterval: number;
  /** Feeds answered 304 to the conditional request (unchanged). */
  notModified: number;
  /** Force-poll only: feeds skipped by the global 1-minute gap. */
  skippedGlobalGap: number;
}

export async function pollFeeds(
  env: CloudflareBindings,
  options?: { force?: boolean },
): Promise<PollStats> {
  const force = options?.force ?? false;
  const storage = createStorage(env);
  const stats: PollStats = {
    feeds: 0, items: 0, matched: 0, sent: 0, duplicates: 0,
    feedErrors: 0, skippedInterval: 0, notModified: 0, skippedGlobalGap: 0,
  };
  const now = Date.now();
  // Loaded once per poll run (was once per job); only active users with keywords.
  const users = await storage.listMatchableUsers().catch((err) => {
    console.error("Failed to list users:", err instanceof Error ? err.message : err);
    return [];
  });
  for (const feed of getFeeds(env)) {
    stats.feeds++;
    const urlHash = await sha256Hex(feed.url);
    const state = await storage.getFeedState(urlHash);

    if (force) {
      // Global gap: the same feed can't be force-fetched by anyone more
      // than once per minute (per-user fairness is handled by the caller).
      if (
        state.lastForcedAt &&
        now - state.lastForcedAt < FORCE_FETCH_GLOBAL_GAP_SECONDS * 1000
      ) {
        stats.skippedGlobalGap++;
        continue;
      }
    } else {
      // Per-feed interval gate: don't fetch more often than the schedule.
      const intervalMs = (feed.intervalMinutes ?? DEFAULT_FEED_INTERVAL_MINUTES) * 60_000;
      if (state.lastPolledAt && now - state.lastPolledAt < intervalMs) {
        stats.skippedInterval++;
        continue;
      }
    }

    let result: Awaited<ReturnType<typeof fetchFeedWithState>>;
    try {
      result = await fetchFeedWithState(feed, state);
    } catch (err) {
      // Dead/slow feed: log, stamp the attempt (so it isn't retried every
      // cron tick), and continue with the rest.
      stats.feedErrors++;
      console.error(`Feed ${feed.url} failed:`, err instanceof Error ? err.message : err);
      await storage
        .saveFeedState(urlHash, {
          ...state,
          lastPolledAt: now,
          ...(force ? { lastForcedAt: now } : {}),
        })
        .catch(() => {});
      continue;
    }

    await storage.saveFeedState(urlHash, {
      etag: result.etag ?? state.etag,
      lastModified: result.lastModified ?? state.lastModified,
      lastPolledAt: now,
      lastForcedAt: force ? now : state.lastForcedAt,
    });

    if (result.notModified) {
      stats.notModified++;
      continue;
    }

    stats.items += result.jobs.length;
    try {
      const r = await processJobsBatch(env, storage, result.jobs, users);
      stats.duplicates += r.duplicates;
      stats.matched += r.matched;
      stats.sent += r.sent;
    } catch (err) {
      console.error(`Failed to process feed ${feed.name}:`, err instanceof Error ? err.message : err);
    }
  }
  return stats;
}

export type ForcePollResult =
  | { allowed: false; retryAfterMs: number }
  | { allowed: true; stats: PollStats };

/**
 * User-triggered refresh (/refresh):
 * - per-user limit: each user may force-fetch once per hour;
 * - global gap: pollFeeds(force) additionally skips any feed force-fetched
 *   by anyone within the last minute.
 * The user's hour is consumed when the refresh is allowed, even if some
 * feeds were skipped by the global gap.
 */
export async function forcePollFeeds(env: CloudflareBindings, userId: number): Promise<ForcePollResult> {
  const storage = createStorage(env);
  const user = await storage.ensureUser(userId);
  const now = Date.now();
  if (user.lastForceFetchAt && now - user.lastForceFetchAt < FORCE_FETCH_USER_COOLDOWN_MS) {
    return { allowed: false, retryAfterMs: FORCE_FETCH_USER_COOLDOWN_MS - (now - user.lastForceFetchAt) };
  }
  await storage.touchForceFetch(userId);
  const stats = await pollFeeds(env, { force: true });
  return { allowed: true, stats };
}

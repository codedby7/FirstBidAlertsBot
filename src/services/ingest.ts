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
import { createStorage } from "./storage";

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

/**
 * Dedupe → match against active users → send. A failing recipient (blocked
 * bot, rate-limit exhaustion, ...) never aborts the remaining sends.
 */
export async function processJob(env: CloudflareBindings, job: JobItem): Promise<ProcessResult> {
  const storage = createStorage(env);
  // Dedupe on both source+id and raw URL, so a job re-sent without an
  // explicit id (id falls back to URL) or via another feed is still caught.
  const keys = [...new Set([await jobKey(job), await sha256Hex(job.url)])];

  for (const key of keys) {
    if (await storage.hasSeen(key)) {
      return { duplicate: true, matched: 0, sent: 0 };
    }
  }
  // Mark before matching so concurrent runs can't double-send.
  for (const key of keys) await storage.markSeen(key);

  // Archive for later (/watch "already found" + /found browsing), then skip
  // alerts for finished listings — they're kept in the archive only.
  await storage.saveJob(await sha256Hex(job.url), job).catch((err) =>
    console.error("Failed to archive job:", err instanceof Error ? err.message : err),
  );
  if (jobStatus(job) === "finished") {
    return { duplicate: false, matched: 0, sent: 0 };
  }

  const users = await storage.listUsers();
  let matched = 0;
  let sent = 0;
  for (const user of users) {
    if (user.paused || user.keywords.length === 0) continue;
    const keyword = findMatch(job, user.keywords);
    if (!keyword) continue;
    matched++;
    try {
      await sendAlert(env, user.userId, job, keyword);
      sent++;
    } catch (err) {
      console.error(`Failed to alert user ${user.userId}:`, err instanceof Error ? err.message : err);
    }
  }
  return { duplicate: false, matched, sent };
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
}

export async function pollFeeds(env: CloudflareBindings): Promise<PollStats> {
  const storage = createStorage(env);
  const stats: PollStats = {
    feeds: 0, items: 0, matched: 0, sent: 0, duplicates: 0,
    feedErrors: 0, skippedInterval: 0, notModified: 0,
  };
  const now = Date.now();
  for (const feed of getFeeds(env)) {
    stats.feeds++;
    const urlHash = await sha256Hex(feed.url);
    const state = await storage.getFeedState(urlHash);

    // Per-feed interval gate: don't fetch more often than the feed's schedule.
    const intervalMs = (feed.intervalMinutes ?? DEFAULT_FEED_INTERVAL_MINUTES) * 60_000;
    if (state.lastPolledAt && now - state.lastPolledAt < intervalMs) {
      stats.skippedInterval++;
      continue;
    }

    let result: Awaited<ReturnType<typeof fetchFeedWithState>>;
    try {
      result = await fetchFeedWithState(feed, state);
    } catch (err) {
      // Dead/slow feed: log, stamp the attempt (so it isn't retried every
      // cron tick), and continue with the rest.
      stats.feedErrors++;
      console.error(`Feed ${feed.url} failed:`, err instanceof Error ? err.message : err);
      await storage.saveFeedState(urlHash, { ...state, lastPolledAt: now }).catch(() => {});
      continue;
    }

    await storage.saveFeedState(urlHash, {
      etag: result.etag ?? state.etag,
      lastModified: result.lastModified ?? state.lastModified,
      lastPolledAt: now,
    });

    if (result.notModified) {
      stats.notModified++;
      continue;
    }

    for (const job of result.jobs) {
      stats.items++;
      try {
        const r = await processJob(env, job);
        if (r.duplicate) stats.duplicates++;
        stats.matched += r.matched;
        stats.sent += r.sent;
      } catch (err) {
        console.error(`Failed to process job ${job.url}:`, err instanceof Error ? err.message : err);
      }
    }
  }
  return stats;
}

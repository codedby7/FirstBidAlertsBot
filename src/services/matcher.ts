import type { JobItem } from "./feeds";
import type { Storage } from "./storage";

/** Lowercase + collapse whitespace. Keywords and job text are both normalized. */
export function normalize(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ").trim();
}

export function normalizeKeyword(raw: string): string {
  return normalize(raw);
}

/** Case-insensitive substring match (supports multi-word phrases). */
export function matchesKeyword(text: string, keyword: string): boolean {
  const kw = normalize(keyword);
  if (!kw) return false;
  return normalize(text).includes(kw);
}

/** First (longest) keyword from the list that matches the job, if any. */
export function findMatch(job: JobItem, keywords: string[]): string | null {
  const text = `${job.title}\n${job.summary}`;
  let best: string | null = null;
  for (const kw of keywords) {
    if (matchesKeyword(text, kw) && (!best || kw.length > best.length)) best = kw;
  }
  return best;
}

/** Async SHA-256 hex digest (available in Workers and Bun/Node 19+). */
export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Dedupe key: hash of source + stable item id (falls back to URL). */
export async function jobKey(job: JobItem): Promise<string> {
  const stable = job.id || job.url;
  return sha256Hex(`${job.source}:${stable}`);
}

// ── Status (running / finished) derived from the feed's deadline ───────────

export type JobStatus = "running" | "finished" | "unknown";
export type JobStatusFilter = "all" | "running" | "finished";

export function parseJobDate(value?: string): number | null {
  if (!value) return null;
  if (/^\d+(\.\d+)?$/.test(value)) {
    const n = Number(value);
    return n < 1e12 ? n * 1000 : n;
  }
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : t;
}

export function jobStatus(job: JobItem, now = Date.now()): JobStatus {
  const expiry = parseJobDate(job.expiresAt);
  if (expiry === null) return "unknown";
  return expiry > now ? "running" : "finished";
}

export function matchesStatus(job: JobItem, filter: JobStatusFilter): boolean {
  if (filter === "all") return true;
  return jobStatus(job) === filter;
}

/**
 * Search the job archive for items matching any keyword, optionally filtered
 * by status. Sorted: running first, then unknown, then finished; newest first
 * within each group (by listed date).
 */
export async function searchJobs(
  storage: Storage,
  keywords: string[],
  filter: JobStatusFilter = "all",
): Promise<JobItem[]> {
  const jobs = await storage.listJobs();
  const matched = jobs.filter(
    (j) => keywords.some((k) => findMatch(j, [k])) && matchesStatus(j, filter),
  );
  const rank = { running: 0, unknown: 1, finished: 2 } as const;
  return matched.sort((a, b) => {
    const byStatus = rank[jobStatus(a)] - rank[jobStatus(b)];
    if (byStatus !== 0) return byStatus;
    return (parseJobDate(b.publishedAt) ?? 0) - (parseJobDate(a.publishedAt) ?? 0);
  });
}

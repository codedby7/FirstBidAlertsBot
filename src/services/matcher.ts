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

/** First (strongest, then longest) keyword from the list that matches the job, if any. */
export function findMatch(job: JobItem, keywords: string[]): string | null {
  let best: { kw: string; tier: number } | null = null;
  for (const kw of keywords) {
    const tier = matchTier(job, kw);
    if (tier === 0) continue;
    if (!best || tier > best.tier || (tier === best.tier && kw.length > best.kw.length)) {
      best = { kw, tier };
    }
  }
  return best?.kw ?? null;
}

// ── Match tiers: structured metadata beats free text ───────────────────────
// 3 = keyword matches a tag or the category (e.g. Remote OK tags, Remotive
//     category) — strongest signal the job is actually about it.
// 2 = keyword in the title.
// 1 = keyword in the cleaned description (URLs/filenames/HTML stripped, so
//     "notice.html" in a link no longer counts as an HTML job).
// 0 = no match.

export type MatchTier = 0 | 1 | 2 | 3;

function normalizeTag(tag: string): string {
  return normalize(tag.replace(/[-_]+/g, " "));
}

/** Description text safe for matching: no tags, URLs, entities, or *.html filenames. */
export function cleanTextForMatch(text: string): string {
  return normalize(
    text
      .replace(/<[^>]*>/g, " ")
      .replace(/https?:\/\/\S+/gi, " ")
      .replace(/&[a-z#0-9]+;/gi, " ")
      .replace(/\b[\w.-]+\.html?\b/gi, " "),
  );
}

export function matchTier(job: JobItem, keyword: string): MatchTier {
  const kw = normalize(keyword);
  if (!kw) return 0;

  for (const tag of job.tags ?? []) {
    const t = normalizeTag(tag);
    if (t && (t === kw || t.includes(kw))) return 3;
  }
  if (job.category && normalizeTag(job.category).includes(kw)) return 3;
  if (normalize(job.title).includes(kw)) return 2;
  if (cleanTextForMatch(job.summary).includes(kw)) return 1;
  return 0;
}

/** Strongest tier at which any of the keywords matches this job. */
export function bestMatchTier(job: JobItem, keywords: string[]): MatchTier {
  let best: MatchTier = 0;
  for (const kw of keywords) {
    const tier = matchTier(job, kw);
    if (tier > best) best = tier;
    if (best === 3) break;
  }
  return best;
}

/** Async SHA-256 hex digest (available in Workers and Bun/Node 19+). */
export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Strip tracking parameters (utm_*) so the same job URL hashes identically. */
export function canonicalizeUrl(raw: string): string {
  try {
    const u = new URL(raw);
    for (const key of [...u.searchParams.keys()]) {
      if (key.toLowerCase().startsWith("utm_")) u.searchParams.delete(key);
    }
    return u.toString();
  } catch {
    return raw;
  }
}

/** Dedupe key: hash of source + stable item id (falls back to canonical URL). */
export async function jobKey(job: JobItem): Promise<string> {
  const raw = job.id || job.url;
  const stable = raw === job.url ? canonicalizeUrl(raw) : raw;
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
 * by status. Sorted: strongest match tier first (tag/category > title >
 * description), then running > unknown > finished, then newest first.
 */
export async function searchJobs(
  storage: Storage,
  keywords: string[],
  filter: JobStatusFilter = "all",
): Promise<JobItem[]> {
  const jobs = await storage.findJobsByKeywords(keywords);
  const matched = jobs
    .map((j) => ({ job: j, tier: bestMatchTier(j, keywords) }))
    .filter(({ job, tier }) => tier > 0 && matchesStatus(job, filter));
  const rank = { running: 0, unknown: 1, finished: 2 } as const;
  return matched
    .sort((a, b) => {
      if (a.tier !== b.tier) return b.tier - a.tier;
      const byStatus = rank[jobStatus(a.job)] - rank[jobStatus(b.job)];
      if (byStatus !== 0) return byStatus;
      return (parseJobDate(b.job.publishedAt) ?? 0) - (parseJobDate(a.job.publishedAt) ?? 0);
    })
    .map(({ job }) => job);
}

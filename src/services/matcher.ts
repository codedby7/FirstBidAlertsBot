import type { JobItem } from "./feeds";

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

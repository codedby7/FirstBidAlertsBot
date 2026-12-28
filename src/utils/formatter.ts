import type { JobItem } from "../services/feeds";
import type { UserRecord } from "../services/storage";
import { jobStatus, normalize, parseJobDate, type JobStatusFilter } from "../services/matcher";
import { JOBS_PAGE_SIZE } from "./constants";

/** Escape text for Telegram HTML parse_mode. */
export function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Escape text for Telegram MarkdownV2 parse_mode. */
export function escapeMarkdownV2(text: string): string {
  return text.replace(/([_*[\]()~`>#+\-=|{}.!])/g, "\\$1");
}

export function stripHtml(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

export function truncate(text: string, max = 80): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Truncate at a word boundary, then escape (never split an HTML entity/tag). */
export function cleanSummary(html: string, max = 200): string {
  const plain = stripHtml(html);
  if (plain.length <= max) return escapeHtml(plain);
  const cut = plain.slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  return `${escapeHtml(lastSpace > 0 ? cut.slice(0, lastSpace) : cut)}…`;
}

/** "3d ago (2026-08-21)" from a feed date; raw text if unparseable. */
export function formatListedDate(value?: string): string {
  if (!value) return "";
  const t = parseJobDate(value);
  if (t === null) return escapeHtml(value);
  const date = new Date(t);
  const dateStr = date.toISOString().slice(0, 10);
  const diffMin = Math.floor((Date.now() - t) / 60000);
  if (diffMin < 0) return dateStr;
  if (diffMin < 60) return `${diffMin}m ago (${dateStr})`;
  const hours = Math.floor(diffMin / 60);
  if (hours < 48) return `${hours}h ago (${dateStr})`;
  return `${Math.floor(hours / 24)}d ago (${dateStr})`;
}

export function jobStatusLabel(job: JobItem): string {
  const s = jobStatus(job);
  if (s === "running") return "🟢 Running";
  if (s === "finished") return "🏁 Finished";
  return "";
}

export function formatJobAlert(job: JobItem, matchedKeyword: string): string {
  const budget = job.budget?.trim() ? escapeHtml(job.budget.trim()) : "N/A";
  const lines = [
    `🚨 New Match: <b>${escapeHtml(matchedKeyword)}</b>`,
    `<b>${escapeHtml(job.title)}</b>`,
    `<i>Source: ${escapeHtml(job.source)} | Budget: ${budget}</i>`,
  ];
  const who = [
    job.company?.trim() ? escapeHtml(job.company.trim()) : "",
    job.category?.trim() ? `🗂 ${escapeHtml(job.category.trim())}` : "",
    job.location?.trim() ? escapeHtml(job.location.trim()) : "",
  ].filter(Boolean);
  if (who.length) lines.push(`<i>${who.join(" · ")}</i>`);
  const meta: string[] = [];
  const listed = formatListedDate(job.publishedAt);
  if (listed) meta.push(`🗓 Listed ${listed}`);
  const status = jobStatusLabel(job);
  if (status) meta.push(status);
  if (meta.length) lines.push(meta.join(" · "));
  const summary = cleanSummary(job.summary);
  if (summary) lines.push("", summary);
  return lines.join("\n");
}

export const FILTER_LABELS: Record<JobStatusFilter, string> = {
  all: "All",
  running: "Running",
  finished: "Finished",
};

/** One page of the /found & "show found jobs" browser (HTML). */
export function formatJobsPage(opts: {
  jobs: JobItem[];
  page: number;
  totalPages: number;
  total: number;
  filter: JobStatusFilter;
  keywords: string[];
}): string {
  const { jobs, page, totalPages, total, filter, keywords } = opts;
  const kwLabel = escapeHtml(keywords.join(", ").slice(0, 40));
  const lines = [
    `🔎 <b>Found jobs</b> matching ${kwLabel ? `<b>${kwLabel}</b> — ` : ""}${total} total · filter: <b>${FILTER_LABELS[filter]}</b> (page ${page + 1}/${totalPages})`,
    "",
  ];
  if (jobs.length === 0) {
    lines.push("No jobs here — try a different filter.");
    return lines.join("\n");
  }
  jobs.forEach((job, i) => {
    const n = page * JOBS_PAGE_SIZE + i + 1;
    const meta: string[] = [`Source: ${escapeHtml(job.source)}`];
    if (job.category?.trim()) meta.push(`Category: ${escapeHtml(job.category.trim())}`);
    const matchedTags = (job.tags ?? []).filter((t) =>
      keywords.some((k) => normalize(t.replace(/[-_]+/g, " ")).includes(normalize(k))),
    );
    if (matchedTags.length) meta.push(`🏷 ${escapeHtml(matchedTags.join(", "))}`);
    if (job.budget?.trim()) meta.push(`Budget: ${escapeHtml(job.budget.trim())}`);
    const listed = formatListedDate(job.publishedAt);
    if (listed) meta.push(`Listed ${listed}`);
    const status = jobStatusLabel(job);
    if (status) meta.push(status);
    lines.push(`${n}. <a href="${escapeHtml(job.url)}">${escapeHtml(job.title)}</a>`);
    lines.push(`<i>${meta.join(" · ")}</i>`);
  });
  return lines.join("\n");
}

export function formatUserList(user: UserRecord): string {
  const status = user.paused ? "⏸ Paused" : "✅ Active";
  if (user.keywords.length === 0) {
    return `Status: ${status}\n\nNo keywords yet. Add one with <code>/watch python</code>.`;
  }
  const list = user.keywords.map((k) => `• ${escapeHtml(k)}`).join("\n");
  return `Status: ${status}\n\n<b>Your keywords</b> (${user.keywords.length})\n${list}`;
}

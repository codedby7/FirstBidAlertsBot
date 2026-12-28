import type { JobItem } from "../services/feeds";
import type { UserRecord } from "../services/storage";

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

export function formatJobAlert(job: JobItem, matchedKeyword: string): string {
  const budget = job.budget?.trim() ? escapeHtml(job.budget.trim()) : "N/A";
  const lines = [
    `🚨 New Match: <b>${escapeHtml(matchedKeyword)}</b>`,
    `<b>${escapeHtml(job.title)}</b>`,
    `<i>Source: ${escapeHtml(job.source)} | Budget: ${budget}</i>`,
  ];
  const summary = cleanSummary(job.summary);
  if (summary) lines.push("", summary);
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

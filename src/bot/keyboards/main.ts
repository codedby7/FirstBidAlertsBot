import { InlineKeyboard } from "grammy";

export function mainKeyboard(): InlineKeyboard {
  return new InlineKeyboard()
    .text("➕ Add Keyword", "menu:add")
    .text("🏷 My Keywords", "menu:list")
    .row()
    .text("📊 Status", "menu:status");
}

export function backKeyboard(): InlineKeyboard {
  return new InlineKeyboard().text("« Back", "menu:home");
}

/** Buttons attached to every job alert. */
export function jobAlertKeyboard(url: string): InlineKeyboard {
  return new InlineKeyboard()
    .url("🔗 View Job", url)
    .row()
    .text("⏸ Pause Alerts", "alerts:pause");
}

/** "Show found jobs" button attached to /watch and /found replies. */
export function foundJobsKeyboard(token: string, count: number): InlineKeyboard {
  return new InlineKeyboard().text(
    `🔎 Show ${count} found job${count === 1 ? "" : "s"}`,
    `jobs:0:${token}:a`,
  );
}

const FILTER_CODES = { all: "a", running: "r", finished: "f" } as const;
const FILTER_LABELS_KB = { all: "All", running: "Running", finished: "Finished" } as const;

/** Prev/Next + status-filter cycle buttons for the found-jobs browser. */
export function jobsPageKeyboard(
  page: number,
  totalPages: number,
  token: string,
  filter: keyof typeof FILTER_CODES,
): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (totalPages > 1) {
    if (page > 0) kb.text("◀ Prev", `jobs:${page - 1}:${token}:${FILTER_CODES[filter]}`);
    if (page < totalPages - 1) kb.text("Next ▶", `jobs:${page + 1}:${token}:${FILTER_CODES[filter]}`);
    kb.row();
  }
  kb.text(`Filter: ${FILTER_LABELS_KB[filter]} 🔁`, `jobsf:${token}:${FILTER_CODES[filter]}`);
  return kb;
}

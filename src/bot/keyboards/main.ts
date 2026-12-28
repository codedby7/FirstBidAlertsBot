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

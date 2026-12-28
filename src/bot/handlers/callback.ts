import type { Bot } from "grammy";
import type { MyContext } from "../context";
import { mainKeyboard, backKeyboard } from "../keyboards/main";
import { HELP_TEXT, SERVICE_NAME, MAX_KEYWORDS } from "../../utils/constants";
import { formatUserList, escapeHtml } from "../../utils/formatter";
import { createStorage } from "../../services/storage";

export function registerCallbackHandlers(bot: Bot<MyContext>): void {
  bot.on("callback_query:data", async (ctx) => {
    const data = ctx.callbackQuery.data;
    const userId = ctx.from.id;
    const storage = createStorage(ctx.env);
    await ctx.answerCallbackQuery().catch(() => {});

    if (data === "menu:add") {
      await ctx.reply(
        `Send <code>/watch python</code> to add a keyword (max ${MAX_KEYWORDS}). Multi-word works too: <code>/watch telegram bot</code>.`,
        { parse_mode: "HTML" },
      );
    } else if (data === "menu:list") {
      const user = await storage.ensureUser(userId);
      await ctx.reply(formatUserList(user), { parse_mode: "HTML", reply_markup: mainKeyboard() });
    } else if (data === "menu:status") {
      const user = await storage.ensureUser(userId);
      const status = user.paused ? "⏸ Paused" : "✅ Active";
      await ctx.reply(
        `Status: ${status}\nKeywords: <b>${user.keywords.length}/${MAX_KEYWORDS}</b>` +
          (user.keywords.length ? `\n${user.keywords.map((k) => `• ${escapeHtml(k)}`).join("\n")}` : ""),
        { parse_mode: "HTML" },
      );
    } else if (data === "menu:help") {
      await ctx.editMessageText(HELP_TEXT, {
        parse_mode: "HTML",
        reply_markup: backKeyboard(),
      }).catch(() => {});
    } else if (data === "menu:about") {
      await ctx.editMessageText(`<b>${SERVICE_NAME}</b> — Telegram bot on Cloudflare Workers.`, {
        parse_mode: "HTML",
        reply_markup: backKeyboard(),
      }).catch(() => {});
    } else if (data === "menu:home") {
      await ctx.editMessageText("👋 Welcome to <b>FirstBid Alerts</b>.", {
        parse_mode: "HTML",
        reply_markup: mainKeyboard(),
      }).catch(() => {});
    } else if (data === "alerts:pause") {
      await storage.setPaused(userId, true);
      await ctx.answerCallbackQuery({ text: "⏸ Alerts paused" }).catch(() => {});
      await ctx.reply("⏸ Alerts paused. /resume to turn them back on.");
    }
  });
}

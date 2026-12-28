import type { CommandContext } from "grammy";
import type { MyContext } from "../context";
import { createStorage } from "../../services/storage";
import { MAX_KEYWORDS } from "../../utils/constants";
import { escapeHtml } from "../../utils/formatter";
import { searchJobs } from "../../services/matcher";
import { foundJobsKeyboard } from "../keyboards/main";

export async function watchCommand(ctx: CommandContext<MyContext>): Promise<void> {
  if (!ctx.from) return;
  const raw = ctx.match?.trim();
  if (!raw) {
    await ctx.reply("Usage: <code>/watch python</code> (multi-word works: <code>/watch telegram bot</code>)", {
      parse_mode: "HTML",
    });
    return;
  }
  const storage = createStorage(ctx.env);
  const result = await storage.addKeyword(ctx.from.id, raw);
  if (result.ok) {
    const keyword = result.user.keywords[result.user.keywords.length - 1];
    // Jobs already archived that match — offer to browse them (paginated).
    const found = await searchJobs(storage, [keyword], "all").catch(() => []);
    const token = found.length > 0 ? await storage.saveSearch(ctx.from.id, [keyword]) : null;
    await ctx.reply(
      `✅ Watching <b>${escapeHtml(keyword)}</b> (${result.user.keywords.length}/${MAX_KEYWORDS}).` +
        (found.length > 0
          ? `\n\nI already found <b>${found.length}</b> listed job${found.length === 1 ? "" : "s"} matching it — tap below to browse.`
          : ""),
      {
        parse_mode: "HTML",
        reply_markup: token ? foundJobsKeyboard(token, found.length) : undefined,
      },
    );
    return;
  }
  const messages = {
    limit: `You hit the ${MAX_KEYWORDS}-keyword limit. Remove one with /unwatch first.`,
    duplicate: "You're already watching that keyword.",
    empty: "Please provide a keyword, e.g. <code>/watch python</code>.",
    "too-long": "Keyword is too long (max 50 characters).",
  } as const;
  await ctx.reply(messages[result.reason], { parse_mode: "HTML" });
}

export async function unwatchCommand(ctx: CommandContext<MyContext>): Promise<void> {
  if (!ctx.from) return;
  const raw = ctx.match?.trim();
  if (!raw) {
    await ctx.reply("Usage: <code>/unwatch python</code>", { parse_mode: "HTML" });
    return;
  }
  const storage = createStorage(ctx.env);
  const before = (await storage.getUser(ctx.from.id)).keywords.length;
  const user = await storage.removeKeyword(ctx.from.id, raw);
  await ctx.reply(
    user.keywords.length < before
      ? `🗑 Removed <b>${escapeHtml(raw.toLowerCase())}</b>. ${user.keywords.length}/${MAX_KEYWORDS} keywords left.`
      : "That keyword wasn't in your list.",
    { parse_mode: "HTML" },
  );
}

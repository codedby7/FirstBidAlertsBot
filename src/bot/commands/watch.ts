import type { CommandContext } from "grammy";
import type { MyContext } from "../context";
import { createStorage } from "../../services/storage";
import { MAX_KEYWORDS } from "../../utils/constants";
import { escapeHtml } from "../../utils/formatter";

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
    await ctx.reply(
      `✅ Watching <b>${escapeHtml(result.user.keywords[result.user.keywords.length - 1])}</b> (${result.user.keywords.length}/${MAX_KEYWORDS}).`,
      { parse_mode: "HTML" },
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

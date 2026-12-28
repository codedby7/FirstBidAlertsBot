import type { CommandContext } from "grammy";
import type { MyContext } from "../context";
import { createStorage } from "../../services/storage";
import { renderJobsPage } from "../jobs";
import type { JobStatusFilter } from "../../services/matcher";

export async function foundCommand(ctx: CommandContext<MyContext>): Promise<void> {
  if (!ctx.from) return;
  const arg = (ctx.match ?? "").trim().toLowerCase();
  const filter: JobStatusFilter =
    arg === "running" || arg === "finished" ? arg : "all";

  const storage = createStorage(ctx.env);
  const user = await storage.ensureUser(ctx.from.id);
  if (user.keywords.length === 0) {
    await ctx.reply("You have no keywords yet — add one with <code>/watch python</code>, then /found shows matching jobs already listed.", {
      parse_mode: "HTML",
    });
    return;
  }

  const token = await storage.saveSearch(ctx.from.id, user.keywords);
  const page = await renderJobsPage(ctx.env, token, user.keywords, filter, 0);
  await ctx.reply(page.text, { parse_mode: "HTML", reply_markup: page.replyMarkup });
}

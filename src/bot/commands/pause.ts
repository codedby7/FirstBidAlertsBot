import type { CommandContext } from "grammy";
import type { MyContext } from "../context";
import { createStorage } from "../../services/storage";

export async function pauseCommand(ctx: CommandContext<MyContext>): Promise<void> {
  if (!ctx.from) return;
  await createStorage(ctx.env).setPaused(ctx.from.id, true);
  await ctx.reply("⏸ Alerts paused. Your keywords are kept — /resume when you're back.");
}

export async function resumeCommand(ctx: CommandContext<MyContext>): Promise<void> {
  if (!ctx.from) return;
  await createStorage(ctx.env).setPaused(ctx.from.id, false);
  await ctx.reply("▶️ Alerts resumed. You'll get matching jobs again.");
}

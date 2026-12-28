import type { CommandContext } from "grammy";
import type { MyContext } from "../context";
import { forcePollFeeds } from "../../services/ingest";

export async function refreshCommand(ctx: CommandContext<MyContext>): Promise<void> {
  if (!ctx.from) return;

  await ctx.reply("🔄 Force-fetching all feeds now…");
  const result = await forcePollFeeds(ctx.env, ctx.from.id);

  if (!result.allowed) {
    const minutes = Math.ceil(result.retryAfterMs / 60_000);
    await ctx.reply(`⏳ You can force-fetch again in ${minutes} minute${minutes === 1 ? "" : "s"} (limit: once per hour).`);
    return;
  }

  const s = result.stats;
  const fetched = s.feeds - s.skippedGlobalGap;
  const lines = [
    "✅ Refresh complete:",
    `• Feeds fetched: ${fetched}${s.skippedGlobalGap ? ` (${s.skippedGlobalGap} skipped — fetched by someone <1 min ago)` : ""}`,
    `• Unchanged (304): ${s.notModified}`,
    `• Items checked: ${s.items} (${s.duplicates} duplicates)`,
    `• New matches sent: ${s.sent}`,
  ];
  if (s.feedErrors) lines.push(`• Feed errors: ${s.feedErrors}`);
  if (s.pruned) lines.push(`• Pruned old jobs: ${s.pruned}`);
  lines.push("", "Use /found to browse everything found.");
  await ctx.reply(lines.join("\n"));
}

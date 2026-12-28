import type { CommandContext } from "grammy";
import type { MyContext } from "../context";
import { mainKeyboard } from "../keyboards/main";
import { escapeHtml } from "../../utils/formatter";
import { createStorage } from "../../services/storage";
import { BOT_IDENTITY } from "../identity";

export async function startCommand(ctx: CommandContext<MyContext>): Promise<void> {
  const name = ctx.from?.first_name ?? "there";
  if (ctx.from) await createStorage(ctx.env).ensureUser(ctx.from.id);
  await ctx.reply(
    [
      `👋 Hello, <b>${escapeHtml(name)}</b>! Welcome to <b>${escapeHtml(BOT_IDENTITY.name)}</b>.`,
      "",
      BOT_IDENTITY.welcomeText,
    ].join("\n"),
    { parse_mode: "HTML", reply_markup: mainKeyboard() },
  );
}

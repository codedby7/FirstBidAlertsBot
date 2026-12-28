import type { CommandContext } from "grammy";
import type { MyContext } from "../context";
import { createStorage } from "../../services/storage";
import { formatUserList } from "../../utils/formatter";
import { mainKeyboard } from "../keyboards/main";

export async function listCommand(ctx: CommandContext<MyContext>): Promise<void> {
  if (!ctx.from) return;
  const user = await createStorage(ctx.env).ensureUser(ctx.from.id);
  await ctx.reply(formatUserList(user), { parse_mode: "HTML", reply_markup: mainKeyboard() });
}

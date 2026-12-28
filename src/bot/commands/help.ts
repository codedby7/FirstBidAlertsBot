import type { CommandContext } from "grammy";
import type { MyContext } from "../context";
import { HELP_TEXT } from "../../utils/constants";

export async function helpCommand(ctx: CommandContext<MyContext>): Promise<void> {
  await ctx.reply(HELP_TEXT, { parse_mode: "HTML" });
}

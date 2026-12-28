import type { Bot } from "grammy";
import type { MyContext } from "../context";

export function registerMessageHandlers(bot: Bot<MyContext>): void {
  // Registered after commands, so /start and /help take precedence.
  bot.on("message:text", async (ctx) => {
    await ctx.reply("I don't understand that yet — try /help.");
  });

  bot.on("message:photo", async (ctx) => {
    await ctx.reply("Photo received.");
  });

  bot.on("message:document", async (ctx) => {
    await ctx.reply("Document received.");
  });
}

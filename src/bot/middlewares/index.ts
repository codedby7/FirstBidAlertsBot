import type { Bot } from "grammy";
import type { MyContext } from "../context";
import { loggerMiddleware } from "./logger";
import { createStorage } from "../../services/storage";

export function registerMiddlewares(bot: Bot<MyContext>): void {
  bot.use(loggerMiddleware);
  // Register every human user on first sight so keyword commands work
  // without an explicit /start first.
  bot.use(async (ctx, next) => {
    if (ctx.from && !ctx.from.is_bot) {
      await createStorage(ctx.env)
        .ensureUser(ctx.from.id)
        .catch((err) => console.error("ensureUser failed:", err));
    }
    await next();
  });
  // Apply `requireAdmin` (./auth) per-command/handler where needed, not globally.
}

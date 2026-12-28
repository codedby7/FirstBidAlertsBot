import { Bot } from "grammy";
import type { MyContext } from "./context";
import { registerMiddlewares } from "./middlewares";
import { registerCommands } from "./commands";
import { registerHandlers } from "./handlers";
import { handleBotError } from "./error-handler";

export function createBot(env: CloudflareBindings): Bot<MyContext> {
  // BOT_INFO (var in wrangler.jsonc) skips the getMe() call on cold starts.
  let botInfo: Bot<MyContext>["botInfo"] | undefined;
  if (env.BOT_INFO) {
    try {
      botInfo = JSON.parse(env.BOT_INFO);
    } catch {
      console.error("Invalid BOT_INFO, falling back to getMe()");
    }
  }

  const bot = new Bot<MyContext>(env.BOT_TOKEN, { botInfo });

  // Inject Cloudflare env into every update context.
  bot.use(async (ctx, next) => {
    ctx.env = env;
    await next();
  });

  registerMiddlewares(bot);
  registerCommands(bot);
  registerHandlers(bot);

  bot.catch(handleBotError);

  return bot;
}

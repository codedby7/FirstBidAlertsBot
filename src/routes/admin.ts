import { Hono } from "hono";
import type { AppEnv } from "../env";

export const adminRoute = new Hono<AppEnv>();

// If ADMIN_TOKEN secret is set, all /admin/* routes require it as a Bearer token.
adminRoute.use(async (c, next) => {
  const expected = c.env.ADMIN_TOKEN;
  if (expected) {
    const auth = c.req.header("Authorization") ?? "";
    if (auth !== `Bearer ${expected}`) {
      return c.json({ ok: false, error: "Unauthorized" }, 401);
    }
  }
  await next();
});

adminRoute.get("/info", (c) => {
  let botInfo: unknown = null;
  if (c.env.BOT_INFO) {
    try {
      botInfo = JSON.parse(c.env.BOT_INFO);
    } catch {
      botInfo = null;
    }
  }
  return c.json({
    ok: true,
    bot: botInfo,
    hasBotToken: Boolean(c.env.BOT_TOKEN),
    hasWebhookSecret: Boolean(c.env.WEBHOOK_SECRET),
  });
});

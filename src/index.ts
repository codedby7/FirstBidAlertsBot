import { Hono } from "hono";
import type { AppEnv } from "./env";
import { healthRoute } from "./routes/health";
import { webhookRoute } from "./routes/webhook";
import { adminRoute } from "./routes/admin";
import { pollFeeds } from "./services/ingest";

const app = new Hono<AppEnv>();

app.route("/", healthRoute);
app.route("/webhook", webhookRoute);
app.route("/admin", adminRoute);

app.onError((err, c) => {
  console.error("Unhandled error:", err);
  return c.json({ ok: false, error: "Internal Server Error" }, 500);
});

export default {
  fetch: app.fetch,
  // Cron Trigger (every 5 min, see wrangler.jsonc): poll RSS/Atom feeds.
  async scheduled(event: ScheduledEvent, env: CloudflareBindings, ctx: ExecutionContext) {
    console.log(`Cron fired: ${event.cron}`);
    ctx.waitUntil(
      pollFeeds(env)
        .then((s) => console.log("Poll done:", JSON.stringify(s)))
        .catch((err) => console.error("Poll failed:", err)),
    );
  },
};

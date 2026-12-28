import { Hono } from "hono";
import { webhookCallback } from "grammy";
import type { AppEnv } from "../env";
import { createBot } from "../bot";
import { processJob } from "../services/ingest";
import type { JobItem } from "../services/feeds";

export const webhookRoute = new Hono<AppEnv>();

function telegramSecret(env: CloudflareBindings): string | undefined {
  const e = env as { TELEGRAM_WEBHOOK_SECRET?: string; WEBHOOK_SECRET?: string };
  return e.TELEGRAM_WEBHOOK_SECRET || e.WEBHOOK_SECRET || undefined;
}

function ingestSecret(env: CloudflareBindings): string | undefined {
  return (env as { INGEST_WEBHOOK_SECRET?: string }).INGEST_WEBHOOK_SECRET || undefined;
}

// POST /webhook — Telegram updates (secret-token header validated by grammY).
webhookRoute.post("/", async (c) => {
  const bot = createBot(c.env);
  const handleUpdate = webhookCallback(bot, "hono", {
    secretToken: telegramSecret(c.env),
  });
  return handleUpdate(c);
});

// POST /webhook/job — external job push (n8n, curl, other services).
webhookRoute.post("/job", async (c) => {
  const expected = ingestSecret(c.env);
  if (expected && c.req.header("X-Webhook-Secret") !== expected) {
    return c.json({ ok: false, error: "Unauthorized" }, 401);
  }
  if (!expected) {
    console.warn("INGEST_WEBHOOK_SECRET not set — accepting unauthenticated job webhook");
  }

  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return c.json({ ok: false, error: "Invalid JSON body" }, 400);
  }
  const { id, title, summary, url, budget, source } = body as Record<string, unknown>;
  if (typeof title !== "string" || !title.trim() || typeof url !== "string" || !url.trim()) {
    return c.json({ ok: false, error: "Both 'title' and 'url' (non-empty strings) are required" }, 400);
  }

  const job: JobItem = {
    id: typeof id === "string" && id ? id : url,
    title,
    summary: typeof summary === "string" ? summary : "",
    url,
    budget: typeof budget === "string" && budget ? budget : undefined,
    source: typeof source === "string" && source ? source : "Webhook",
  };

  const result = await processJob(c.env, job);
  return c.json({ ok: true, ...result });
});

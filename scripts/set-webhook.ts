#!/usr/bin/env bun
// Register/delete the Telegram webhook for the deployed Worker.
//
// Usage:
//   bun run scripts/set-webhook.ts https://firstbid.<account>.workers.dev/webhook
//   bun run scripts/set-webhook.ts --delete
//   WEBHOOK_URL=https://.../webhook bun run scripts/set-webhook.ts [--drop-pending]
//
// Reads BOT_TOKEN / WEBHOOK_SECRET from the environment or .dev.vars.

import { readFileSync, existsSync } from "node:fs";
import { getMe, telegramApi } from "../src/services/api";

function loadDevVars(): void {
  if (!existsSync(".dev.vars")) return;
  for (const line of readFileSync(".dev.vars", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
}

async function main(): Promise<void> {
  loadDevVars();
  const args = process.argv.slice(2);
  const urlArg = args.find((a) => a.startsWith("http"));
  const webhookUrl = urlArg ?? process.env.WEBHOOK_URL;
  const token = process.env.BOT_TOKEN;
  const secret = process.env.WEBHOOK_SECRET;

  if (!token) throw new Error("BOT_TOKEN is not set (env or .dev.vars)");
  if (!args.includes("--delete") && !webhookUrl) {
    throw new Error("Webhook URL missing. Pass it as an argument or set WEBHOOK_URL.");
  }

  const me = await getMe(token);
  console.log(`Bot: @${me.username} (${me.id})`);
  console.log("BOT_INFO =", JSON.stringify(me));

  if (args.includes("--delete")) {
    await telegramApi(token, "deleteWebhook", { drop_pending_updates: args.includes("--drop-pending") });
    console.log("Webhook deleted.");
    return;
  }

  const result = await telegramApi<{ url: string }>(token, "setWebhook", {
    url: webhookUrl,
    secret_token: secret || undefined,
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: args.includes("--drop-pending"),
  });
  console.log("Webhook set to:", result.url);
  console.log(await telegramApi(token, "getWebhookInfo"));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

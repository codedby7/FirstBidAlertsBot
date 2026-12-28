# FirstBid Alerts (`@FirstBidAlertsBot`)

Telegram bot on Cloudflare Workers (TypeScript + Hono + grammY) that polls
RSS/Atom job feeds every 5 minutes (Cron) and also accepts pushed jobs via
webhook, then alerts users whose keywords match. Deduplication via KV
(7-day TTL), so the same job is never sent twice.

## Commands

`/start` `/watch <keyword>` `/unwatch <keyword>` `/list` `/pause` `/resume`
`/test` (sample alert preview) `/help` — max 10 keywords per user.

## Setup

```bash
npm install            # or: bun install
cp .dev.vars.example .dev.vars   # fill BOT_TOKEN + secrets
npx wrangler kv namespace create KV   # paste the id into wrangler.jsonc
npm run types          # regenerate worker-configuration.d.ts
npm run dev            # wrangler dev (local)
```

Secrets for production:

```bash
npx wrangler secret put BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put INGEST_WEBHOOK_SECRET
npm run deploy
```

Register the Telegram webhook (after deploy; `BOT_INFO` printed by the
script can be pasted into `wrangler.jsonc` vars to skip `getMe()` per request):

```bash
curl "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook?url=https://<your-worker>.workers.dev/webhook&secret_token=<TELEGRAM_WEBHOOK_SECRET>&allowed_updates=[\"message\",\"callback_query\"]"
# or: bun run scripts/set-webhook.ts https://<your-worker>.workers.dev/webhook
```

Update bot name/descriptions/commands/photo: edit `src/bot/identity.ts`, then
`bun run sync-profile` (add `--photo` to also upload `assets/logo.jpg`).

Push a job (connect n8n or anything else the same way):

```bash
curl -X POST https://<your-worker>.workers.dev/webhook/job \
  -H "content-type: application/json" \
  -H "X-Webhook-Secret: <INGEST_WEBHOOK_SECRET>" \
  -d '{"id":"job-1","title":"Python Telegram bot wanted","summary":"Build a bot…","url":"https://example.com/jobs/1","budget":"$250","source":"Upwork"}'
```

## Notes

- Feeds: defaults in `src/services/feeds.ts`; override with a comma-separated
  `FEED_URLS` var/secret.
- Storage: KV binding `KV` (`user:{id}` records, `seen:{hash}` dedupe keys).
  Without KV configured, an in-memory fallback keeps local dev working.
- Cron: `*/5 * * * *` in `wrangler.jsonc` → `scheduled` in `src/index.ts`.

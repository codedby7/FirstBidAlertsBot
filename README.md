# FirstBid Alerts (`@FirstBidAlertsBot`)

Telegram bot on Cloudflare Workers (TypeScript + Hono + grammY) that polls
RSS/Atom job feeds every 5 minutes (Cron) and also accepts pushed jobs via
webhook, then alerts users whose keywords match. Deduplication via D1
(7-day TTL), so the same job is never sent twice.

## Commands

`/start` `/watch <keyword>` `/unwatch <keyword>` `/list` `/pause` `/resume`
`/test` (sample alert preview) `/found [running|finished]` (browse jobs
already listed, paginated) `/refresh` (force-fetch feeds now; once per hour
per user, plus a global 1-minute gap between force-fetches of the same
feed) `/help` — max 10 keywords per user. When `/watch`
adds a keyword, already-found matching jobs are offered for browsing.
Listings with a past deadline are archived as *finished* and never alerted;
alerts/pages show listed date, budget, company/location, and status when
the feed provides them.

## Setup

```bash
npm install            # or: bun install
cp .dev.vars.example .dev.vars   # fill BOT_TOKEN + secrets
npx wrangler d1 create firstbid  # paste the database_id into wrangler.jsonc
npx wrangler d1 migrations apply firstbid --local   # create local schema
npm run types          # regenerate worker-configuration.d.ts
npm run dev            # wrangler dev (local)
```

Secrets for production:

```bash
npx wrangler secret put BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
npx wrangler secret put INGEST_WEBHOOK_SECRET
npx wrangler d1 migrations apply firstbid --remote  # create production schema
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

- Feeds (`src/services/feeds.ts`): Freelancer.com, Authentic Jobs, ProBlogger,
  We Work Remotely (all/programming/design/devops), Remote OK, Remotive,
  Jobicy, Working Nomads, Himalayas APIs, and Hacker News “Who is hiring”
  (Algolia). Override with a comma-separated `FEED_URLS` var/secret — the
  parser (RSS or JSON API) is inferred from each URL. Each feed has a custom
  `intervalMinutes` poll schedule (5–60m; cron still fires every 5m), and
  feeds are fetched conditionally with stored ETag/`Last-Modified`
  validators (304 = unchanged, body skipped) where the server supports them.
- Storage: D1 binding `DB` (`migrations/`), normalized SaaS schema — `users` +
  `user_keywords` (per-field atomic updates, matchable-users query), `jobs` +
  `job_tags` (archive with a SQL keyword pre-filter), and `seen_keys` (dedupe,
  7-day TTL). Search tokens and per-feed fetch state live in the generic
  `store` table. Feed ingestion writes in batches (`db.batch()`, bulk dedupe
  query). Without a DB binding, an in-memory fallback keeps local dev/tests
  working.
- Cron: `*/5 * * * *` in `wrangler.jsonc` → `scheduled` in `src/index.ts`.

## Docs

- [`docs/telegram-bot-production-tips.md`](docs/telegram-bot-production-tips.md) —
  production Telegram-bot / Cloudflare Workers lessons (D1 schema design,
  batching, dedupe, retention) learned building this bot.

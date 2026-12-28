// ── Bot identity: the single source of truth ──────────────────────────────
// Edit this file to change the bot's name, descriptions, welcome/help texts,
// command list, and profile photo — then run:  bun run sync-profile
// (scripts/sync-bot-profile.ts pushes name/descriptions/commands/photo to
// Telegram via setMyName/setMyDescription/setMyShortDescription/setMyCommands.)
// Telegram limits: name ≤64, shortDescription ≤120, description ≤512 chars.

export interface BotCommandInfo {
  command: string;
  /** Plain-text label shown in Telegram's "/" command menu. */
  description: string;
  /** HTML line shown in the in-bot /help text. */
  help: string;
}

export const BOT_IDENTITY = {
  name: "FirstBid Alerts",
  username: "FirstBidAlertsBot",

  /** Telegram short description (≤120 chars), shown before a chat with the bot. */
  shortDescription:
    "Instant alerts when freelance jobs match your keywords — /watch python to start, /test to preview.",

  /** Telegram full description (≤512 chars), shown on the bot profile. */
  description: [
    "FirstBid Alerts monitors freelance job feeds (RSS/Atom) and pushed webhooks, filters new listings by your keywords, and sends instant Telegram alerts with a direct View Job button.",
    "",
    "Use /watch <keyword> to start getting matches, /list to manage keywords, /pause to mute alerts without losing them, and /test to preview an alert.",
  ].join("\n"),

  /** Body of the /start reply (HTML), after the personalized greeting line. */
  welcomeText: [
    "I monitor freelance job feeds and ping you instantly when a listing matches your keywords.",
    "",
    "Add one with <code>/watch python</code>, then try <code>/test</code> to preview an alert.",
  ].join("\n"),

  /** Profile photo uploaded by scripts/sync-bot-profile.ts --photo. */
  profilePhotoPath: "assets/logo.jpg",

  commands: [
    { command: "start", description: "Start the bot and see quick actions", help: "/start — start the bot" },
    { command: "watch", description: "Add a keyword to watch, e.g. /watch python", help: "/watch &lt;keyword&gt; — add a keyword (e.g. <code>/watch python</code>)" },
    { command: "unwatch", description: "Remove a keyword", help: "/unwatch &lt;keyword&gt; — remove a keyword" },
    { command: "list", description: "Your keywords and alert status", help: "/list — your keywords and alert status" },
    { command: "pause", description: "Pause alerts (keywords are kept)", help: "/pause — pause alerts (keywords are kept)" },
    { command: "resume", description: "Resume alerts", help: "/resume — resume alerts" },
    { command: "test", description: "Preview a sample job alert", help: "/test — preview a sample job alert" },
    { command: "found", description: "Browse found jobs (filter: running/finished)", help: "/found — browse jobs matching your keywords already listed; /found running or /found finished to filter" },
    { command: "refresh", description: "Force-fetch feeds now (once per hour)", help: "/refresh — force-fetch all feeds now (once per hour per user)" },
    { command: "help", description: "Show help", help: "/help — this help" },
  ] as BotCommandInfo[],
} as const;

/** In-bot /help text (HTML), generated from the identity above. */
export const HELP_TEXT = [
  `<b>${BOT_IDENTITY.name}</b> — instant alerts for freelance jobs matching your keywords.`,
  "",
  "<b>Commands</b>",
  ...BOT_IDENTITY.commands.map((c) => c.help),
].join("\n");

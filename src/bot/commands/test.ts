import type { CommandContext } from "grammy";
import type { MyContext } from "../context";
import type { JobItem } from "../../services/feeds";
import { formatJobAlert } from "../../utils/formatter";
import { jobAlertKeyboard } from "../keyboards/main";

const SAMPLE_JOB: JobItem = {
  id: "sample-1",
  title: "Need a Telegram bot for token-gated alerts (Python or Node.js)",
  summary:
    "Looking for someone to build a small webhook bot that filters job listings by keyword and sends instant Telegram alerts. Fixed-price, async-friendly team, payment on delivery.",
  url: "https://example.com/jobs/sample-1",
  budget: "$250 fixed",
  source: "Demo",
};

export async function testCommand(ctx: CommandContext<MyContext>): Promise<void> {
  await ctx.reply(formatJobAlert(SAMPLE_JOB, "telegram bot"), {
    parse_mode: "HTML",
    reply_markup: jobAlertKeyboard(SAMPLE_JOB.url),
  });
}

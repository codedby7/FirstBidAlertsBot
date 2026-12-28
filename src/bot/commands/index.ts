import type { Bot } from "grammy";
import type { MyContext } from "../context";
import { startCommand } from "./start";
import { helpCommand } from "./help";
import { watchCommand, unwatchCommand } from "./watch";
import { listCommand } from "./list";
import { pauseCommand, resumeCommand } from "./pause";
import { testCommand } from "./test";
import { foundCommand } from "./found";
import { refreshCommand } from "./refresh";

export function registerCommands(bot: Bot<MyContext>): void {
  bot.command("start", startCommand);
  bot.command("help", helpCommand);
  bot.command("watch", watchCommand);
  bot.command("unwatch", unwatchCommand);
  bot.command("list", listCommand);
  bot.command("pause", pauseCommand);
  bot.command("resume", resumeCommand);
  bot.command("test", testCommand);
  bot.command("found", foundCommand);
  bot.command("refresh", refreshCommand);
}

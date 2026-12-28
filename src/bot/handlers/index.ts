import type { Bot } from "grammy";
import type { MyContext } from "../context";
import { registerCallbackHandlers } from "./callback";
import { registerMessageHandlers } from "./message";

export function registerHandlers(bot: Bot<MyContext>): void {
  registerCallbackHandlers(bot);
  registerMessageHandlers(bot);
}

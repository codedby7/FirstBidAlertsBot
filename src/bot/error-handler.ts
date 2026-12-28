import { GrammyError, HttpError, type BotError } from "grammy";
import type { MyContext } from "./context";

export function handleBotError(err: BotError<MyContext>): void {
  const { ctx, error } = err;

  if (error instanceof GrammyError) {
    console.error(`Error in update ${ctx.update.update_id}:`, error.description);
  } else if (error instanceof HttpError) {
    console.error(`HTTP error in update ${ctx.update.update_id}:`, error);
  } else {
    console.error(`Unknown error in update ${ctx.update.update_id}:`, error);
  }

  // Best-effort user notification; never throw from the error handler.
  ctx.reply("Something went wrong. Please try again later.").catch(() => {});
}

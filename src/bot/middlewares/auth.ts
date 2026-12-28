import type { MiddlewareFn } from "grammy";
import type { MyContext } from "../context";

export function isAdmin(ctx: MyContext): boolean {
  const ids = (ctx.env.ADMIN_IDS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (ids.length === 0) return false;
  return ctx.from?.id !== undefined && ids.includes(String(ctx.from.id));
}

/** Gate a handler/command to ADMIN_IDS. If ADMIN_IDS is unset, nobody passes. */
export const requireAdmin: MiddlewareFn<MyContext> = async (ctx, next) => {
  if (!isAdmin(ctx)) {
    await ctx.reply("Access denied.");
    return;
  }
  await next();
};

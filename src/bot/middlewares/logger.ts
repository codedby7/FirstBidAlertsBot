import type { MiddlewareFn } from "grammy";
import type { MyContext } from "../context";

export const loggerMiddleware: MiddlewareFn<MyContext> = async (ctx, next) => {
  const start = Date.now();
  const text = ctx.message?.text ?? ctx.callbackQuery?.data ?? "";
  const updateKind =
    Object.keys(ctx.update).find((k) => k !== "update_id") ?? "update";
  console.log(
    `[update ${ctx.update.update_id}] ${ctx.from?.id ?? "-"} ${updateKind}` +
      (text ? ` ${JSON.stringify(text.slice(0, 80))}` : ""),
  );
  await next();
  console.log(`[update ${ctx.update.update_id}] done in ${Date.now() - start}ms`);
};

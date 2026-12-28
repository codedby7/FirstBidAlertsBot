// Framework-agnostic Telegram Bot API client (no grammY dependency).
// Used by scripts/set-webhook.ts and available to routes/cron/services.

type TelegramResponse<T> = { ok: boolean; result?: T; description?: string };

export async function telegramApi<T>(
  token: string,
  method: string,
  payload: Record<string, unknown> = {},
): Promise<T> {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = (await res.json()) as TelegramResponse<T>;
  if (!data.ok) {
    throw new Error(`Telegram ${method} failed: ${data.description ?? res.status}`);
  }
  return data.result as T;
}

export interface BotInfo {
  id: number;
  is_bot: boolean;
  first_name: string;
  username?: string;
}

export function getMe(token: string): Promise<BotInfo> {
  return telegramApi<BotInfo>(token, "getMe");
}

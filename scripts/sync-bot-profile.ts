#!/usr/bin/env bun
// Push bot identity (src/bot/identity.ts) to Telegram:
//   setMyName, setMyDescription, setMyShortDescription, setMyCommands
//   (+ setMyProfilePhoto with --photo)
//
// Usage:
//   bun run scripts/sync-bot-profile.ts [--photo]
//
// Reads BOT_TOKEN from the environment or .dev.vars.
// Edit src/bot/identity.ts, then re-run this to update the profile by code.

import { readFileSync, existsSync } from "node:fs";
import { basename } from "node:path";
import { getMe, telegramApi } from "../src/services/api";
import { BOT_IDENTITY } from "../src/bot/identity";

function loadDevVars(): void {
  if (!existsSync(".dev.vars")) return;
  for (const line of readFileSync(".dev.vars", "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
  }
}

async function setProfilePhoto(token: string, path: string): Promise<void> {
  const fileName = basename(path);
  const bytes = readFileSync(path);
  // Sniff magic bytes rather than trusting the extension (e.g. PNG data in a .jpg file).
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const form = new FormData();
  form.append("photo", JSON.stringify({ type: "static", photo: `attach://${fileName}` }));
  form.append(fileName, new Blob([bytes], { type: isPng ? "image/png" : "image/jpeg" }), fileName);
  const res = await fetch(`https://api.telegram.org/bot${token}/setMyProfilePhoto`, {
    method: "POST",
    body: form,
  });
  const data = (await res.json()) as { ok: boolean; description?: string };
  if (!data.ok) throw new Error(`setMyProfilePhoto failed: ${data.description ?? res.status}`);
}

async function main(): Promise<void> {
  loadDevVars();
  const token = process.env.BOT_TOKEN;
  if (!token) throw new Error("BOT_TOKEN is not set (env or .dev.vars)");

  const me = await getMe(token);
  console.log(`Bot: @${me.username} (${me.id})`);
  if (me.username !== BOT_IDENTITY.username) {
    console.warn(
      `⚠️  identity.username is @${BOT_IDENTITY.username} but BOT_TOKEN belongs to @${me.username}`,
    );
  }

  await telegramApi(token, "setMyName", { name: BOT_IDENTITY.name });
  console.log("✓ name:", BOT_IDENTITY.name);

  await telegramApi(token, "setMyDescription", { description: BOT_IDENTITY.description });
  console.log("✓ description updated");

  await telegramApi(token, "setMyShortDescription", {
    short_description: BOT_IDENTITY.shortDescription,
  });
  console.log("✓ short description updated");

  await telegramApi(token, "setMyCommands", {
    commands: BOT_IDENTITY.commands.map(({ command, description }) => ({ command, description })),
  });
  console.log(`✓ ${BOT_IDENTITY.commands.length} commands registered`);

  if (process.argv.includes("--photo")) {
    const path = BOT_IDENTITY.profilePhotoPath;
    if (!existsSync(path)) throw new Error(`Profile photo not found: ${path}`);
    await setProfilePhoto(token, path);
    console.log("✓ profile photo:", path);
  }

  await logCurrent(token);
}

async function logCurrent(token: string): Promise<void> {
  console.log("name:", await telegramApi(token, "getMyName", {}));
  console.log("short_description:", await telegramApi(token, "getMyShortDescription", {}));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

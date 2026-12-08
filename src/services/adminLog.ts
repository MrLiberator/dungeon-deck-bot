/**
 * Admin logger — writes events to a local log file AND sends to a Telegram group.
 * Set ADMIN_LOG_CHAT_ID in .env to enable Telegram logging.
 */

import type { Telegram } from "telegraf";
import { appendFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const LOG_FILE = resolve(fileURLToPath(import.meta.url), "../../../data/bot.log");

async function writeFile(line: string): Promise<void> {
  const ts = new Date().toISOString();
  try {
    await appendFile(LOG_FILE, `[${ts}] ${line}\n`, "utf8");
  } catch {
    // Ignore write errors (e.g. data/ not mounted yet)
  }
}

let tg: Telegram | null = null;
const CHAT_ID = process.env.ADMIN_LOG_CHAT_ID ? Number(process.env.ADMIN_LOG_CHAT_ID) : null;

export function initAdminLog(telegram: Telegram): void {
  tg = telegram;
}

async function send(text: string): Promise<void> {
  if (!tg || !CHAT_ID) return;
  try {
    await tg.sendMessage(CHAT_ID, text, { parse_mode: "Markdown" });
  } catch {
    // Never let logging crash the bot
  }
}

// ── Events ────────────────────────────────────────────────────────────────────

export async function logNewUser(userId: number, name: string, lang: string): Promise<void> {
  const line = `NEW_USER id=${userId} name="${name}" lang=${lang}`;
  void writeFile(line);
  await send(`👤 *New user*\nID: \`${userId}\`\nName: ${name}\nLang: ${lang}`);
}

export async function logRunFinished(params: {
  userId: number;
  userName: string;
  survived: boolean;
  gold: number;
  earned: number;
  hp: number;
  turns: number;
  isDaily: boolean;
  isAbyss?: boolean;
}): Promise<void> {
  const mode = params.isAbyss ? "Abyss" : params.isDaily ? "Daily" : "Normal";
  const result = params.survived ? "WIN" : "LOSS";
  void writeFile(
    `RUN_${result} mode=${mode} id=${params.userId} name="${params.userName}" ` +
    `gold=${params.gold} earned=${params.earned} hp=${params.hp} turns=${params.turns}`
  );
  const modeEmoji = params.isAbyss ? "🌀 Abyss" : params.isDaily ? "📅 Daily" : "⚔️ Normal";
  const resultEmoji = params.survived ? "✅ Win" : "💀 Loss";
  await send(
    `${resultEmoji}  ${modeEmoji}\n` +
    `👤 ${params.userName} (\`${params.userId}\`)\n` +
    `💰 ${params.gold} gold → kept ${params.earned}  |  ❤️ ${params.hp} HP  |  🃏 ${params.turns} turns`
  );
}

export async function logStarsPurchase(params: {
  userId: number;
  userName: string;
  amount: number;
  feature: string;
  chargeId: string;
}): Promise<void> {
  void writeFile(
    `STARS_PURCHASE id=${params.userId} name="${params.userName}" ` +
    `amount=${params.amount} feature=${params.feature} charge=${params.chargeId}`
  );
  await send(
    `⭐ *Stars purchase*\n` +
    `👤 ${params.userName} (\`${params.userId}\`)\n` +
    `Amount: **${params.amount}⭐**  |  Feature: ${params.feature}\n` +
    `Charge ID: \`${params.chargeId}\``
  );
}

export async function logError(context: string, err: unknown): Promise<void> {
  const msg = err instanceof Error ? err.message : String(err);
  void writeFile(`ERROR context=${context} msg="${msg.slice(0, 200)}"`);
  await send(`🔴 *Error* in \`${context}\`\n\`\`\`\n${msg.slice(0, 300)}\n\`\`\``);
}

export async function logBotStart(): Promise<void> {
  const now = new Date().toISOString();
  void writeFile(`BOT_START`);
  await send(`🟢 *Bot started*\n${now}`);
}

import type { ChatRecord } from "../storage/models.js";
import { loadChats, saveChats } from "../storage/repo.js";
import { yearWeekUTC, ymdUTC } from "./time.js";

function emptyChat(chatId: number, title: string): ChatRecord {
  return {
    chatId,
    title,
    totalGold: 0,
    runsToday: 0,
    leaderboard: { daily: {}, weekly: {}, allTime: {} },
    lastDailyResetYmd: ymdUTC(),
    lastWeeklyResetYearWeek: yearWeekUTC()
  };
}

function ensureResets(chat: ChatRecord) {
  const today = ymdUTC();
  const yw = yearWeekUTC();

  if (chat.lastDailyResetYmd !== today) {
    chat.leaderboard.daily = {};
    chat.runsToday = 0;
    chat.lastDailyResetYmd = today;
  }
  if (chat.lastWeeklyResetYearWeek !== yw) {
    chat.leaderboard.weekly = {};
    chat.lastWeeklyResetYearWeek = yw;
  }
}

function addScore(board: Record<string, number>, userId: number, score: number) {
  const k = String(userId);
  board[k] = (board[k] ?? 0) + score;
}

export async function upsertChat(chatId: number, title: string): Promise<ChatRecord> {
  const data = await loadChats();
  if (!("chats" in data) || !Array.isArray(data.chats)) return emptyChat(chatId, title);
  let chat = data.chats.find((c) => c.chatId === chatId);
  if (!chat) {
    chat = emptyChat(chatId, title);
    data.chats.push(chat);
    await saveChats(data);
    return chat;
  }
  if (title && chat.title !== title) chat.title = title;
  ensureResets(chat);
  await saveChats(data);
  return chat;
}

export async function recordChatRun(chatId: number, title: string, userId: number, gold: number): Promise<void> {
  const data = await loadChats();
  if (!("chats" in data) || !Array.isArray(data.chats)) data.chats = [];
  let chat = data.chats.find((c) => c.chatId === chatId);
  if (!chat) {
    chat = emptyChat(chatId, title);
    data.chats.push(chat);
  }
  if (title) chat.title = title;
  ensureResets(chat);

  chat.totalGold += gold;
  chat.runsToday += 1;
  addScore(chat.leaderboard.daily, userId, gold);
  addScore(chat.leaderboard.weekly, userId, gold);
  addScore(chat.leaderboard.allTime, userId, gold);

  await saveChats(data);
}

export type Period = "daily" | "weekly" | "allTime";

export function topList(board: Record<string, number>, limit = 10): { userId: number; score: number }[] {
  return Object.entries(board)
    .map(([k, v]) => ({ userId: Number(k), score: v }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** +1 % per unique all-time player in this chat, +5 % per group chat the user has ever played in. */
export async function calculateGroupBonus(userId: number, chatId: number): Promise<number> {
  try {
    const data = await loadChats();
    const chats = Array.isArray(data.chats) ? data.chats : [];
    const thisChat = chats.find((c) => c.chatId === chatId);
    const uniquePlayersInChat = thisChat ? Object.keys(thisChat.leaderboard.allTime).length : 0;
    const userSharedChats = chats.filter((c) => String(userId) in c.leaderboard.allTime).length;
    return uniquePlayersInChat * 0.01 + userSharedChats * 0.05;
  } catch {
    return 0;
  }
}

export async function getChatLeaderboard(chatId: number, title: string, period: Period): Promise<{ chat: ChatRecord; list: { userId: number; score: number }[] }> {
  const data = await loadChats();
  if (!("chats" in data) || !Array.isArray(data.chats)) data.chats = [];
  let chat = data.chats.find((c) => c.chatId === chatId);
  if (!chat) {
    chat = emptyChat(chatId, title);
    data.chats.push(chat);
    await saveChats(data);
  }
  if (title) chat.title = title;
  ensureResets(chat);
  await saveChats(data);
  const board = chat.leaderboard[period] ?? {};
  return { chat, list: topList(board, 10) };
}


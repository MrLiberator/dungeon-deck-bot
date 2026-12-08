import type { DailyScore } from "../storage/models.js";
import { loadDaily, saveDaily } from "../storage/repo.js";
import { ymdUTC } from "./time.js";
import type { DailyScenario } from "../game/types.js";

export function dailySeedFromYmd(ymd: string): number {
  return Number(ymd);
}

const scenarios: DailyScenario[] = ["chaos", "easy", "traps", "gold", "monster", "risk", "hard"];

export function dailyScenarioFromDate(ts = Date.now()): DailyScenario {
  return scenarios[new Date(ts).getUTCDay()]!;
}

export function dailyScore(gold: number, hp: number): number {
  return gold + hp * 2;
}

function normalizeLeaderboard(raw: Record<string, DailyScore | number> | undefined): Record<string, DailyScore> {
  const normalized: Record<string, DailyScore> = {};
  for (const [userId, value] of Object.entries(raw ?? {})) {
    if (typeof value === "number") {
      normalized[userId] = { gold: value, hp: 0, score: dailyScore(value, 0), updatedAt: 0 };
    } else {
      normalized[userId] = {
        gold: Number(value.gold ?? 0),
        hp: Number(value.hp ?? 0),
        score: Number((value as any).score ?? dailyScore(Number(value.gold ?? 0), Number(value.hp ?? 0))),
        updatedAt: Number(value.updatedAt ?? 0)
      };
    }
  }
  return normalized;
}

export async function getOrResetDaily(): Promise<{ ymd: string; seed: number; scenario: DailyScenario; leaderboard: Record<string, DailyScore> }> {
  const today = ymdUTC();
  const seed = dailySeedFromYmd(today);
  const scenario = dailyScenarioFromDate();
  const data = await loadDaily();
  const cur = data.state;
  if (!cur || cur.ymd !== today) {
    data.state = { ymd: today, seed, scenario, leaderboard: {}, updatedAt: Date.now() };
    await saveDaily(data);
    return { ymd: today, seed, scenario, leaderboard: {} };
  }

  cur.leaderboard = normalizeLeaderboard(cur.leaderboard as Record<string, DailyScore | number>);
  cur.scenario = cur.scenario ?? scenario;
  await saveDaily(data);
  return { ymd: cur.ymd, seed: cur.seed, scenario: cur.scenario, leaderboard: cur.leaderboard };
}

export async function recordDailyResult(userId: number, gold: number, hp: number): Promise<void> {
  const data = await loadDaily();
  const today = ymdUTC();
  const seed = dailySeedFromYmd(today);
  const scenario = dailyScenarioFromDate();
  if (!data.state || data.state.ymd !== today) {
    data.state = { ymd: today, seed, scenario, leaderboard: {}, updatedAt: Date.now() };
  }

  data.state.leaderboard = normalizeLeaderboard(data.state.leaderboard as Record<string, DailyScore | number>);
  const k = String(userId);
  const prev = data.state.leaderboard[k];
  const score = dailyScore(gold, hp);
  const next = { gold, hp, score, updatedAt: Date.now() };
  if (!prev || score > prev.score || (score === prev.score && gold > prev.gold)) {
    data.state.leaderboard[k] = next;
  }
  data.state.updatedAt = Date.now();
  await saveDaily(data);
}

export async function getDailyLeaderboard(limit = 10): Promise<{ ymd: string; seed: number; scenario: DailyScenario; list: { userId: number; gold: number; hp: number; score: number }[] }> {
  const daily = await getOrResetDaily();
  const list = Object.entries(daily.leaderboard)
    .map(([userId, score]) => ({ userId: Number(userId), gold: score.gold, hp: score.hp, score: score.score }))
    .sort((a, b) => b.score - a.score || b.gold - a.gold || a.userId - b.userId)
    .slice(0, limit);
  return { ymd: daily.ymd, seed: daily.seed, scenario: daily.scenario, list };
}

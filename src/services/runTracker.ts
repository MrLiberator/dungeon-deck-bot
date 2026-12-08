import type { RunRecord } from "../storage/models.js";
import { appendGameLog, loadRuns, saveRuns } from "../storage/repo.js";
import { addAchievement, bumpUserRunStats, recordDailyWin } from "../store.js";
import { calculateGroupBonus, recordChatRun } from "./leaderboards.js";
import { recordDailyResult } from "./daily.js";
import { recordDuelResult } from "./duels.js";
import { logRunFinished } from "./adminLog.js";

export async function appendRun(record: RunRecord): Promise<void> {
  const data = await loadRuns();
  if (!("runs" in data) || !Array.isArray(data.runs)) data.runs = [];
  data.runs.push(record);
  await saveRuns(data);
}

export async function onRunFinished(params: {
  runId: string;
  userId: number;
  userName: string;
  gold: number;
  hp: number;
  survived: boolean;
  turns: number;
  chatId?: number;
  chatTitle?: string;
  isDaily: boolean;
  scenario?: string;
  duelId?: string;
  hasInsurance?: boolean;
  runStats?: { damageTakenTotal: number; damageDealtTotal: number; goldEarnedFromSelling: number };
  // Extended run metadata for achievements
  characterClass?: string;
  survivorCharmUsed?: boolean;
  abyssCycles?: number;
  endInventoryCount?: number;
  relicsCount?: number;
  isAbyss?: boolean;
}): Promise<{ earned: number; newAchievements: string[] }> {
  const createdAt = Date.now();
  const newAchievements: string[] = [];

  const unlock = async (key: string) => {
    const added = await addAchievement(params.userId, key);
    if (added) newAchievements.push(key);
  };

  await appendRun({
    runId: params.runId,
    userId: params.userId,
    chatId: params.chatId,
    gold: params.gold,
    survived: params.survived,
    isDaily: params.isDaily,
    duelId: params.duelId,
    createdAt
  });

  // Apply group-chat growth bonus on top of base gold
  let goldForStats = params.gold;
  if (params.chatId) {
    const bonus = await calculateGroupBonus(params.userId, params.chatId);
    if (bonus > 0) goldForStats = Math.floor(params.gold * (1 + bonus));
  }

  const result = await bumpUserRunStats(params.userId, goldForStats, params.survived, params.hasInsurance, params.runStats);
  const fallback = params.survived ? goldForStats : Math.floor(goldForStats * (params.hasInsurance ? 0.5 : 0.25));
  const earned = result?.earned ?? fallback;

  void appendGameLog({
    runId: params.runId,
    userId: params.userId,
    username: params.userName,
    isDaily: params.isDaily,
    scenario: params.scenario,
    result: params.survived ? "win" : "loss",
    gold: params.gold,
    goldEarned: earned,
    hp: params.hp,
    turns: params.turns,
    createdAt
  });

  if (params.chatId && params.chatTitle) {
    await recordChatRun(params.chatId, params.chatTitle, params.userId, params.gold);
  }

  if (params.isDaily) {
    await recordDailyResult(params.userId, params.gold, params.hp);
    if (params.survived) {
      void recordDailyWin(params.userId);
      if (params.hp === 1) await unlock("daily_1hp_win");
    }
  }

  if (params.duelId) {
    await recordDuelResult(params.duelId, params.userId, params.gold, params.survived);
  }

  // ── Achievements ────────────────────────────────────────────────────────────

  const totalRuns = result?.user.runs ?? 0;

  // Veteran milestones (cumulative runs)
  if (totalRuns >= 10)  await unlock("veteran_10");
  if (totalRuns >= 50)  await unlock("veteran_50");
  if (totalRuns >= 100) await unlock("veteran_100");
  if (totalRuns >= 200) await unlock("veteran_200");

  // Streak milestones
  const streak = result?.user.streak ?? 0;
  if (streak >= 7)  await unlock("streak_7");
  if (streak >= 30) await unlock("streak_30");

  if (params.survived) {
    await unlock("first_win");

    if (params.gold >= 150) await unlock("gold_hoarder");
    if (params.endInventoryCount === 0) await unlock("minimalist");
    if (params.survivorCharmUsed) await unlock("lucky_charm");

    // Class wins
    if (params.characterClass === "warrior")  await unlock("class_warrior_win");
    if (params.characterClass === "rogue")    await unlock("class_rogue_win");
    if (params.characterClass === "mage")     await unlock("class_mage_win");
    if (params.characterClass === "defender") await unlock("class_defender_win");
  }

  // Abyss achievements (win or not — exploring abyss counts)
  if (params.isAbyss) {
    await unlock("abyss_explorer");
    if ((params.abyssCycles ?? 0) >= 3) await unlock("abyss_master");
  }

  void logRunFinished({
    userId:   params.userId,
    userName: params.userName,
    survived: params.survived,
    gold:     params.gold,
    earned,
    hp:       params.hp,
    turns:    params.turns,
    isDaily:  params.isDaily,
    isAbyss:  params.isAbyss ?? false
  });

  return { earned, newAchievements };
}

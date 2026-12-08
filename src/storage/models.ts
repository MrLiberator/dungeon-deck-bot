import type { Lang } from "../i18n/index.js";
import type { DailyScenario } from "../game/types.js";

export type PlayerStats = {
  damageTakenTotal: number;
  damageDealtTotal: number;
  goldEarnedFromSelling: number;
};

export type WeeklyRewardState = {
  weekId: string;          // "2026-W18"
  claimedDays: number[];   // ISO weekday: 1=Mon … 7=Sun
  lastClaimedDate: string; // "YYYY-MM-DD" — prevent double-claim
};

export type GamblingStats = {
  bets: number;
  wagered: number;
  won: number;
};

/** Map of accessory key → current tier (1..N). Missing key = tier 0 (not owned). */
export type AccessoryTiers = Record<string, number>;

export type UserRecord = {
  userId: number;
  name: string;
  lang: Lang;
  totalGold: number;
  runs: number;
  bestRun: number;
  lastPlayedAt: number;
  lastGroupId?: number;
  purchasedAbilities?: string[];
  equippedAbilities?: string[];
  achievements?: string[];
  weeklyReward?: WeeklyRewardState;
  playerStats?: PlayerStats;
  lastDailyWinDate?: string; // "DD.MM" of last daily win
  stars?: number;            // Telegram Stars balance (in-game)
  streak?: number;           // consecutive play days
  lastStreakDate?: string;   // "YYYY-MM-DD" of last streak update
  gamblingStats?: GamblingStats;
  accessories?: AccessoryTiers;
};

export type GameLogRecord = {
  runId: string;
  userId: number;
  username: string;
  isDaily: boolean;
  scenario?: string;
  result: "win" | "loss";
  gold: number;
  goldEarned: number;
  hp: number;
  turns: number;
  createdAt: number;
};

export type ChatRecord = {
  chatId: number;
  title: string;
  totalGold: number;
  runsToday: number;
  leaderboard: {
    daily: Record<string, number>;
    weekly: Record<string, number>;
    allTime: Record<string, number>;
  };
  lastDailyResetYmd?: string;
  lastWeeklyResetYearWeek?: string;
};

export type RunRecord = {
  runId: string;
  userId: number;
  chatId?: number;
  gold: number;
  survived: boolean;
  isDaily: boolean;
  duelId?: string;
  createdAt: number;
};

export type DuelRecord = {
  duelId: string;
  chatId?: number;
  player1: number;
  player2: number;
  seed: number;
  createdAt: number;
  acceptedAt?: number;
  declinedAt?: number;
  results: Record<string, { gold: number; survived: boolean; finishedAt: number }>;
};

export type DailyState = {
  ymd: string;
  seed: number;
  scenario?: DailyScenario;
  leaderboard: Record<string, DailyScore>;
  updatedAt: number;
};

export type DailyScore = {
  gold: number;
  hp: number;
  score: number;
  updatedAt: number;
};

export type UsersFile = { users: UserRecord[] };
export type ChatsFile = { chats: ChatRecord[] };
export type RunsFile = { runs: RunRecord[] };
export type DuelsFile = { duels: DuelRecord[] };
export type DailyFile = { state: DailyState | null };
export type GameLogsFile = { logs: GameLogRecord[] };


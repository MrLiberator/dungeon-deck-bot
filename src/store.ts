import type { Lang } from "./i18n/index.js";
import type { AbilityKey, AccessoryBonuses, CharacterClass, DailyScenario, RunState } from "./game/types.js";
import { newRun } from "./game/engine.js";
import type { GamblingStats, UserRecord } from "./storage/models.js";
import { loadUsers, saveUsers } from "./storage/repo.js";
import { logNewUser } from "./services/adminLog.js";
import { accessoryBonusAt, accessoryNextCost, ACCESSORY_CATALOG, MAX_EQUIPPED, SHOP_CATALOG, WEEKLY_REWARDS } from "./services/shop.js";

type Session = {
  user: UserRecord;
  run?: RunState;
  runMeta?: { chatId?: number; isDaily?: boolean; dailyScenario?: DailyScenario; duelId?: string; isAbyss?: boolean; createdAt: number; ownerId: number; groupBonusPct?: number; groupMessageId?: number; groupRoundNum?: number };
};

const sessions = new Map<number, Session>();
let usersCache: { users: UserRecord[] } | null = null;
let saving: Promise<void> | null = null;

// ── Helpers ─────────────────────────────────────────────────────────────────

function getISOWeekId(date: Date = new Date()): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

function getTodayISO(): string {
  const d = new Date();
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function getYesterdayISO(): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - 1);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
}

function getTodayISODay(): number {
  const day = new Date().getUTCDay();
  return day === 0 ? 7 : day;
}

function msUntilNextUTCMidnight(): number {
  const now = new Date();
  const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  return next.getTime() - now.getTime();
}

function displayName(from: any): string {
  const parts = [from?.first_name, from?.last_name].filter(Boolean);
  const joined = parts.join(" ").trim();
  return joined || from?.username || `user_${from?.id ?? "?"}`;
}

// ── Persistence ──────────────────────────────────────────────────────────────

async function ensureUsersLoaded(): Promise<void> {
  if (usersCache) return;
  usersCache = await loadUsers();
  if (!("users" in usersCache) || !Array.isArray(usersCache.users)) usersCache = { users: [] };
}

async function saveUsersNow(): Promise<void> {
  if (!usersCache) return;
  if (saving) return saving;
  saving = (async () => {
    await saveUsers(usersCache!);
  })().finally(() => {
    saving = null;
  });
  return saving;
}

// ── Session ──────────────────────────────────────────────────────────────────

export async function getOrCreateSession(userId: number, from?: any): Promise<Session> {
  const existing = sessions.get(userId);
  if (existing) return existing;
  await ensureUsersLoaded();
  const name = from ? displayName(from) : `user_${userId}`;
  const found = usersCache!.users.find((u) => u.userId === userId);
  const user: UserRecord =
    found ??
    ({
      userId,
      name,
      lang: "uk",
      totalGold: 0,
      runs: 0,
      bestRun: 0,
      lastPlayedAt: 0
    } satisfies UserRecord);

  // Back-fill optional fields for existing users
  if (!user.purchasedAbilities) user.purchasedAbilities = [];
  if (!user.equippedAbilities)  user.equippedAbilities  = [];
  if (!user.achievements)       user.achievements       = [];
  if (user.stars === undefined) user.stars = 0;

  if (!found) {
    usersCache!.users.push(user);
    void saveUsersNow();
    void logNewUser(userId, user.name, user.lang);
  } else if (from && user.name !== name) {
    user.name = name;
    void saveUsersNow();
  }

  const s: Session = { user };
  sessions.set(userId, s);
  return s;
}

export async function getUserLang(userId: number, from?: any): Promise<Lang> {
  const s = await getOrCreateSession(userId, from);
  return s.user.lang ?? "uk";
}

export async function setUserLang(userId: number, lang: Lang, from?: any): Promise<void> {
  const s = await getOrCreateSession(userId, from);
  s.user.lang = lang;
  void saveUsersNow();
}

export async function setLastGroupId(userId: number, chatId: number, from?: any): Promise<void> {
  const s = await getOrCreateSession(userId, from);
  s.user.lastGroupId = chatId;
  void saveUsersNow();
}

// ── Run ───────────────────────────────────────────────────────────────────────

export function calculateAccessoryBonuses(tiers?: Record<string, number>): AccessoryBonuses {
  const t = tiers ?? {};
  return {
    hpBonus:   accessoryBonusAt("vitality_amulet",  t["vitality_amulet"]  ?? 0),
    goldMult:  accessoryBonusAt("luck_ring",        t["luck_ring"]        ?? 0),
    atkBonus:  accessoryBonusAt("sharpening_stone", t["sharpening_stone"] ?? 0),
    defBonus:  accessoryBonusAt("reinforced_shield", t["reinforced_shield"] ?? 0)
  };
}

export async function startNewRun(
  userId: number,
  opts?: { seed?: number; chatId?: number; isDaily?: boolean; dailyScenario?: DailyScenario; duelId?: string; isAbyss?: boolean; groupBonusPct?: number; characterClass?: CharacterClass },
  from?: any
): Promise<Session> {
  const s = await getOrCreateSession(userId, from);
  const seed = (opts?.seed ?? ((userId ^ Date.now()) + Math.floor(Math.random() * 0xffffffff))) >>> 0;
  const equipped = (s.user.equippedAbilities ?? []) as AbilityKey[];
  const accBonuses = calculateAccessoryBonuses(s.user.accessories);
  s.run = newRun(seed, equipped, opts?.dailyScenario, opts?.isDaily, opts?.isAbyss, opts?.characterClass, accBonuses);
  s.runMeta = {
    chatId: opts?.chatId,
    isDaily: opts?.isDaily,
    dailyScenario: opts?.dailyScenario,
    duelId: opts?.duelId,
    isAbyss: opts?.isAbyss,
    createdAt: Date.now(),
    ownerId: userId,
    groupBonusPct: opts?.groupBonusPct
  };
  return s;
}

export function getActiveRun(userId: number): { run?: RunState; meta?: Session["runMeta"] } {
  const s = sessions.get(userId);
  return { run: s?.run, meta: s?.runMeta };
}

export function setGroupMessageId(userId: number, messageId: number): void {
  const s = sessions.get(userId);
  if (s?.runMeta) s.runMeta.groupMessageId = messageId;
}

export function setGroupRoundNum(userId: number, round: number): void {
  const s = sessions.get(userId);
  if (s?.runMeta) s.runMeta.groupRoundNum = round;
}

/** Deducts `amount` gold from user's total account gold. Returns how much was actually deducted. */
export async function deductTotalGold(userId: number, amount: number): Promise<number> {
  await ensureUsersLoaded();
  const u = usersCache!.users.find((x) => x.userId === userId);
  if (!u) return 0;
  const actual = Math.min(amount, u.totalGold);
  u.totalGold = Math.max(0, u.totalGold - amount);
  void saveUsersNow();
  return actual;
}

export async function clearRun(userId: number): Promise<void> {
  const s = sessions.get(userId);
  if (!s) return;
  s.run = undefined;
  s.runMeta = undefined;
}

// ── Stats ─────────────────────────────────────────────────────────────────────

export async function bumpUserRunStats(
  userId: number,
  runGold: number,
  survived: boolean,
  hasInsurance?: boolean,
  runStats?: { damageTakenTotal: number; damageDealtTotal: number; goldEarnedFromSelling: number }
): Promise<{ user: UserRecord; earned: number } | null> {
  await ensureUsersLoaded();
  const u = usersCache!.users.find((x) => x.userId === userId);
  if (!u) return null;
  const retention = survived ? 1 : (hasInsurance ? 0.5 : 0.25);
  const earned = survived ? runGold : Math.floor(runGold * retention);
  u.totalGold += earned;
  u.runs += 1;
  u.bestRun = Math.max(u.bestRun, runGold);
  u.lastPlayedAt = Date.now();

  // Streak tracking
  const today = getTodayISO();
  const yesterday = getYesterdayISO();
  if (u.lastStreakDate !== today) {
    if (u.lastStreakDate === yesterday) {
      u.streak = (u.streak ?? 0) + 1;
    } else {
      u.streak = 1;
    }
    u.lastStreakDate = today;
  }
  if (runStats) {
    if (!u.playerStats) u.playerStats = { damageTakenTotal: 0, damageDealtTotal: 0, goldEarnedFromSelling: 0 };
    u.playerStats.damageTakenTotal += runStats.damageTakenTotal;
    u.playerStats.damageDealtTotal += runStats.damageDealtTotal;
    u.playerStats.goldEarnedFromSelling += runStats.goldEarnedFromSelling;
  }
  void saveUsersNow();
  return { user: u, earned };
}

export async function recordDailyWin(userId: number): Promise<void> {
  await ensureUsersLoaded();
  const u = usersCache!.users.find((x) => x.userId === userId);
  if (!u) return;
  const d = new Date();
  u.lastDailyWinDate = `${String(d.getUTCDate()).padStart(2, "0")}.${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  void saveUsersNow();
}

// ── Shop ──────────────────────────────────────────────────────────────────────

export async function purchaseAbility(userId: number, key: string): Promise<"ok" | "already_owned" | "insufficient_funds" | "not_in_catalog"> {
  const entry = SHOP_CATALOG.find((a) => a.key === key);
  if (!entry) return "not_in_catalog";
  const s = await getOrCreateSession(userId);
  if ((s.user.purchasedAbilities ?? []).includes(key)) return "already_owned";
  if ((s.user.totalGold ?? 0) < entry.price) return "insufficient_funds";
  s.user.totalGold -= entry.price;
  s.user.purchasedAbilities = [...(s.user.purchasedAbilities ?? []), key];
  void saveUsersNow();
  return "ok";
}

export async function toggleEquipAbility(userId: number, key: string): Promise<"equipped" | "unequipped" | "not_owned" | "max_equipped"> {
  const s = await getOrCreateSession(userId);
  if (!(s.user.purchasedAbilities ?? []).includes(key)) return "not_owned";
  const equipped = s.user.equippedAbilities ?? [];
  if (equipped.includes(key)) {
    s.user.equippedAbilities = equipped.filter((k) => k !== key);
    void saveUsersNow();
    return "unequipped";
  }
  if (equipped.length >= MAX_EQUIPPED) return "max_equipped";
  s.user.equippedAbilities = [...equipped, key];
  void saveUsersNow();
  return "equipped";
}

// ── Achievements ──────────────────────────────────────────────────────────────

export async function addAchievement(userId: number, key: string): Promise<boolean> {
  await ensureUsersLoaded();
  const u = usersCache!.users.find((x) => x.userId === userId);
  if (!u) return false;
  if (!u.achievements) u.achievements = [];
  if (u.achievements.includes(key)) return false;
  u.achievements.push(key);
  void saveUsersNow();
  return true;
}

// ── Weekly reward ─────────────────────────────────────────────────────────────

export type WeeklyRewardResult = {
  claimed: boolean;
  reward?: { type: "gold"; amount: number } | { type: "ability"; key: string };
  claimedDays: number[];
  weekId: string;
  msUntilNext: number;
};

export async function claimWeeklyReward(userId: number, from?: any): Promise<WeeklyRewardResult> {
  const s = await getOrCreateSession(userId, from);
  const weekId = getISOWeekId();
  const todayDate = getTodayISO();
  const todayDay = getTodayISODay();

  // Reset on new week
  if (!s.user.weeklyReward || s.user.weeklyReward.weekId !== weekId) {
    s.user.weeklyReward = { weekId, claimedDays: [], lastClaimedDate: "" };
  }

  const wr = s.user.weeklyReward;

  if (wr.lastClaimedDate === todayDate) {
    return { claimed: false, claimedDays: wr.claimedDays, weekId, msUntilNext: msUntilNextUTCMidnight() };
  }

  const entry = WEEKLY_REWARDS.find((r) => r.isoDay === todayDay)!;
  let reward: WeeklyRewardResult["reward"];

  if (entry.type === "ability") {
    const alreadyHas = (s.user.purchasedAbilities ?? []).includes(entry.key);
    if (alreadyHas) {
      const amount = entry.goldFallback;
      s.user.totalGold += amount;
      reward = { type: "gold", amount };
    } else {
      if (!s.user.purchasedAbilities) s.user.purchasedAbilities = [];
      s.user.purchasedAbilities.push(entry.key);
      reward = { type: "ability", key: entry.key };
    }
  } else {
    s.user.totalGold += entry.amount;
    reward = { type: "gold", amount: entry.amount };
  }

  wr.claimedDays.push(todayDay);
  wr.lastClaimedDate = todayDate;
  void saveUsersNow();

  return { claimed: true, reward, claimedDays: wr.claimedDays, weekId, msUntilNext: msUntilNextUTCMidnight() };
}

// ── Stars ──────────────────────────────────────────────────────────────────────

export async function getUserStars(userId: number): Promise<number> {
  await ensureUsersLoaded();
  const u = usersCache!.users.find((x) => x.userId === userId);
  return u?.stars ?? 0;
}

export async function addStars(userId: number, amount: number): Promise<number> {
  await ensureUsersLoaded();
  const u = usersCache!.users.find((x) => x.userId === userId);
  if (!u) return 0;
  u.stars = (u.stars ?? 0) + amount;
  void saveUsersNow();
  return u.stars;
}

/** Returns true if stars were deducted, false if insufficient. */
export async function deductStars(userId: number, amount: number): Promise<boolean> {
  await ensureUsersLoaded();
  const u = usersCache!.users.find((x) => x.userId === userId);
  if (!u || (u.stars ?? 0) < amount) return false;
  u.stars = (u.stars ?? 0) - amount;
  void saveUsersNow();
  return true;
}

// ── Gambling ──────────────────────────────────────────────────────────────────

export const MIN_BET = 5;

export type GamblingRollResult =
  | { ok: false; reason: "insufficient_funds" | "invalid_bet" }
  | { ok: true; roll: number; outcome: "lose" | "win" | "jackpot" | "mega_jackpot"; payout: number; net: number; newTotal: number };

export type GamblingBoxResult =
  | { ok: false; reason: "insufficient_funds" }
  | { ok: true; payout: number; net: number; newTotal: number; tier: "empty" | "small" | "medium" | "big" | "jackpot" | "mega" };

function bumpGambling(u: UserRecord, wagered: number, won: number): void {
  if (!u.gamblingStats) u.gamblingStats = { bets: 0, wagered: 0, won: 0 };
  u.gamblingStats.bets += 1;
  u.gamblingStats.wagered += wagered;
  u.gamblingStats.won += won;
}

/**
 * Roll a d20 and resolve bet. House edge ~15%.
 *   1-14 (70%): LOSE
 *   15-18 (20%): WIN 1.5×
 *   19 (5%): JACKPOT 3×
 *   20 (5%): MEGA JACKPOT 8×
 */
export async function gamblingRoll(userId: number, betAmount: number): Promise<GamblingRollResult> {
  if (!Number.isInteger(betAmount) || betAmount < MIN_BET) {
    return { ok: false, reason: "invalid_bet" };
  }
  await ensureUsersLoaded();
  const u = usersCache!.users.find((x) => x.userId === userId);
  if (!u || u.totalGold < betAmount) return { ok: false, reason: "insufficient_funds" };

  u.totalGold -= betAmount;
  const roll = Math.ceil(Math.random() * 20);

  let outcome: "lose" | "win" | "jackpot" | "mega_jackpot";
  let payout: number;

  if (roll <= 14)        { outcome = "lose";          payout = 0; }
  else if (roll <= 18)   { outcome = "win";           payout = Math.floor(betAmount * 1.5); }
  else if (roll === 19)  { outcome = "jackpot";       payout = betAmount * 3; }
  else                   { outcome = "mega_jackpot";  payout = betAmount * 8; }

  u.totalGold += payout;
  const net = payout - betAmount;
  bumpGambling(u, betAmount, Math.max(0, net));
  void saveUsersNow();
  return { ok: true, roll, outcome, payout, net, newTotal: u.totalGold };
}

/** Open a mystery box for 40g — random prize tier (slightly negative EV). */
export async function gamblingMysteryBox(userId: number): Promise<GamblingBoxResult> {
  const cost = 40;
  await ensureUsersLoaded();
  const u = usersCache!.users.find((x) => x.userId === userId);
  if (!u || u.totalGold < cost) return { ok: false, reason: "insufficient_funds" };

  u.totalGold -= cost;

  const rand = Math.random();
  let tier: "empty" | "small" | "medium" | "big" | "jackpot" | "mega";
  let payout: number;
  // Tuned for ~5% house edge with chase-the-mega-jackpot hook
  if (rand < 0.50)       { tier = "empty";   payout = 0; }
  else if (rand < 0.75)  { tier = "small";   payout = 25; }
  else if (rand < 0.87)  { tier = "medium";  payout = 60; }
  else if (rand < 0.95)  { tier = "big";     payout = 120; }
  else if (rand < 0.995) { tier = "jackpot"; payout = 300; }
  else                   { tier = "mega";    payout = 800; }

  u.totalGold += payout;
  const net = payout - cost;
  bumpGambling(u, cost, Math.max(0, net));
  void saveUsersNow();
  return { ok: true, payout, net, newTotal: u.totalGold, tier };
}

// ── Accessories ───────────────────────────────────────────────────────────────

export type AccessoryUpgradeResult =
  | { ok: false; reason: "unknown_accessory" | "max_tier" | "insufficient_funds" }
  | { ok: true; newTier: number; newBonus: number; newTotal: number; cost: number };

export async function upgradeAccessory(userId: number, key: string): Promise<AccessoryUpgradeResult> {
  const def = ACCESSORY_CATALOG.find((a) => a.key === key);
  if (!def) return { ok: false, reason: "unknown_accessory" };

  await ensureUsersLoaded();
  const u = usersCache!.users.find((x) => x.userId === userId);
  if (!u) return { ok: false, reason: "unknown_accessory" };
  if (!u.accessories) u.accessories = {};

  const currentTier = u.accessories[key] ?? 0;
  const cost = accessoryNextCost(key, currentTier);
  if (cost === undefined) return { ok: false, reason: "max_tier" };
  if (u.totalGold < cost) return { ok: false, reason: "insufficient_funds" };

  u.totalGold -= cost;
  u.accessories[key] = currentTier + 1;
  const newTier = u.accessories[key]!;
  const newBonus = def.bonuses[newTier - 1] ?? 0;
  void saveUsersNow();
  return { ok: true, newTier, newBonus, newTotal: u.totalGold, cost };
}

export function getUserStreak(userId: number): number {
  return sessions.get(userId)?.user.streak ?? 0;
}

export function getUserGamblingStats(userId: number): GamblingStats | undefined {
  return sessions.get(userId)?.user.gamblingStats;
}

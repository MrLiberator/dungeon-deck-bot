export type ShopAbility = {
  key: string;
  price: number; // in gold
  emoji: string;
};

export const MAX_EQUIPPED = 3;

export const SHOP_CATALOG: ShopAbility[] = [
  { key: "peek",        price: 40,  emoji: "👁"  },
  { key: "greed",       price: 50,  emoji: "💸"  },
  { key: "shield_bash", price: 50,  emoji: "⚔️" },
  { key: "swap",        price: 60,  emoji: "🔀"  },
  { key: "redraw",      price: 70,  emoji: "🔄"  },
  { key: "insurance",   price: 80,  emoji: "🏦"  },
];

export const PASSIVE_ABILITIES = new Set(["greed", "insurance"]);

export type WeeklyRewardEntry =
  | { isoDay: number; type: "gold"; amount: number }
  | { isoDay: number; type: "ability"; key: string; goldFallback: number };

// Mon=1 … Sun=7
export const WEEKLY_REWARDS: WeeklyRewardEntry[] = [
  { isoDay: 1, type: "gold",    amount: 15 },
  { isoDay: 2, type: "gold",    amount: 20 },
  { isoDay: 3, type: "gold",    amount: 25 },
  { isoDay: 4, type: "gold",    amount: 30 },
  { isoDay: 5, type: "gold",    amount: 35 },
  { isoDay: 6, type: "gold",    amount: 50 },
  { isoDay: 7, type: "ability", key: "insurance", goldFallback: 80 },
];

// ── Accessories ───────────────────────────────────────────────────────────────

export type AccessoryKey = "luck_ring" | "vitality_amulet" | "sharpening_stone" | "reinforced_shield";

export type AccessoryDef = {
  key: AccessoryKey;
  emoji: string;
  /** Per-tier costs in gold. Tier N → costs[N-1] to reach. */
  costs: number[];
  /** Per-tier bonus values (e.g. 1,2,3 for HP). */
  bonuses: number[];
};

export const ACCESSORY_CATALOG: AccessoryDef[] = [
  { key: "luck_ring",         emoji: "💍", costs: [300, 800, 2000, 5000, 12000], bonuses: [0.05, 0.10, 0.20, 0.35, 0.50] },
  { key: "vitality_amulet",   emoji: "📿", costs: [200, 600, 1500, 3500, 8000],  bonuses: [1, 2, 3, 4, 5] },
  { key: "sharpening_stone",  emoji: "🗡", costs: [400, 1200, 3000, 7000],        bonuses: [1, 2, 3, 4] },
  { key: "reinforced_shield", emoji: "🛡", costs: [400, 1200, 3000, 7000],        bonuses: [1, 2, 3, 4] }
];

export function accessoryDef(key: string): AccessoryDef | undefined {
  return ACCESSORY_CATALOG.find((a) => a.key === key);
}

/** Bonus value at given tier (1..N). Tier 0 = no bonus. */
export function accessoryBonusAt(key: string, tier: number): number {
  const def = accessoryDef(key);
  if (!def || tier <= 0) return 0;
  return def.bonuses[Math.min(tier, def.bonuses.length) - 1] ?? 0;
}

/** Cost to upgrade from current tier to next. Returns undefined if at max. */
export function accessoryNextCost(key: string, currentTier: number): number | undefined {
  const def = accessoryDef(key);
  if (!def) return undefined;
  if (currentTier >= def.costs.length) return undefined;
  return def.costs[currentTier];
}

/** Bonus that would apply if upgraded from current tier. */
export function accessoryNextBonus(key: string, currentTier: number): number | undefined {
  const def = accessoryDef(key);
  if (!def) return undefined;
  if (currentTier >= def.bonuses.length) return undefined;
  return def.bonuses[currentTier];
}

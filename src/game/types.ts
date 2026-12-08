export type CardType = "monster" | "weapon" | "shield" | "potion" | "gold" | "ability" | "trap" | "relic";

export type MonsterCard = {
  id: string; type: "monster"; hp: number; maxHp: number; name: string;
  armor?: number;      // reduces weapon damage dealt to monster
  poison?: boolean;    // poisons player when tanked
  berserker?: boolean; // deals +3 dmg when below 50% HP
};
export type WeaponCard  = { id: string; type: "weapon";  value: number; name: string };
export type ShieldCard  = { id: string; type: "shield";  value: number; name: string };
export type PotionCard  = { id: string; type: "potion";  value: number; name: string };
export type GoldCard    = { id: string; type: "gold";    value: number; name: string };
export type AbilityCard = { id: string; type: "ability"; key: string;   name: string; desc: string };
export type TrapCard    = { id: string; type: "trap";    damage: number; poison?: number; name: string };

export type RelicKey = "ancient_amulet" | "warriors_crest" | "shield_rune" | "thiefs_ring" | "survivors_charm";
export type RelicCard = { id: string; type: "relic"; key: RelicKey; name: string };

export type Card = MonsterCard | WeaponCard | ShieldCard | PotionCard | GoldCard | AbilityCard | TrapCard | RelicCard;

export type WeaponSlot   = { value: number; name: string };
export type ShieldSlot   = { value: number; name: string };

export type InventoryItem =
  | { kind: "weapon"; value: number; name: string }
  | { kind: "shield"; value: number; name: string }
  | { kind: "potion"; value: number; name: string }
  | { kind: "gold";   value: number; name: string };

export type LogEntry =
  | { kind: "i18n";   key: string; vars?: Record<string, string | number> }
  | { kind: "marker"; value: string };

export type CharacterClass = "warrior" | "rogue" | "mage" | "defender";

export type AccessoryBonuses = {
  hpBonus: number;        // applied at start
  goldMult: number;       // 0.0 to 0.5 (extra multiplier on gold cards)
  atkBonus: number;       // +ATK to all weapons
  defBonus: number;       // +DEF to all shields
};

export type RunState = {
  runId: string;
  maxHp: number;
  hp: number;
  gold: number;
  weaponSlot?: WeaponSlot;
  shieldSlot?: ShieldSlot;
  inventory: InventoryItem[];
  inventoryLimit: number;
  deck: Card[];
  visible: Card[];
  discard: Card[];
  depth: number;
  round: number;
  isDead: boolean;
  isWon: boolean;
  log: LogEntry[];
  abilities: AbilityKey[];
  usedAbilities: AbilityKey[];
  buffs: RunBuffs;
  runStats: RunStats;
  hintUsedCount: number;
  autoPlayUsed: boolean;
  isDaily?: boolean;
  dailyScenario?: DailyScenario;
  isAbyss?: boolean;
  abyssCycle?: number;
  abyssSeed?: number;
  characterClass?: CharacterClass;
  accessoryBonuses?: AccessoryBonuses;
};

export type AbilityKey =
  | "double_gold" | "first_aid" | "steel_blade" | "buckler" | "scavenger"
  | "shield_bash" | "redraw" | "peek" | "swap" | "greed" | "insurance";

export type RunBuffs = {
  peekActive?: number;
  poisoned?: number;      // rounds of poison remaining (1 dmg/round)
  survivorUsed?: boolean; // Survivor's Charm one-use flag
  relics?: RelicKey[];    // collected relic keys
};

export type RunStats = {
  damageTakenTotal: number;
  damageDealtTotal: number;
  goldEarnedFromSelling: number;
};

export type GameMsg = { key: string; vars?: Record<string, string | number> };

export type CardAction =
  | "weapon_use"
  | "equip"
  | "sell"
  | "store"
  | "monster_attack"
  | "monster_tank"
  | "potion_use"
  | "gold_take"
  | "gold_ignore"
  | "trap_trigger"
  | "relic_take";

export type InventoryAction = "weapon_use" | "equip" | "sell" | "potion_use" | "gold_take";

export type EquipmentSlotKey = "weapon" | "shield";

export type DailyScenario = "easy" | "traps" | "gold" | "monster" | "risk" | "hard" | "chaos";

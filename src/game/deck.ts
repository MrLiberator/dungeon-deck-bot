import { shuffleInPlace, mulberry32 } from "./rng.js";
import type { AbilityKey, Card, DailyScenario, RelicKey } from "./types.js";

function id(prefix: string, n: number) {
  return `${prefix}_${n}`;
}

function monsterName(hp: number): string {
  if (hp <= 5)  return "Imp";
  if (hp <= 6)  return "Ghoul";
  if (hp <= 7)  return "Wraith";
  if (hp <= 8)  return "Banshee";
  if (hp <= 9)  return "Oni";
  if (hp <= 10) return "Demon";
  if (hp <= 12) return "Minotaur";
  if (hp <= 14) return "Chimera";
  if (hp <= 16) return "Dragon";
  return "Titan";
}

function weaponName(value: number): string {
  if (value <= 2) return "Dagger";
  if (value <= 3) return "Shortsword";
  if (value <= 4) return "Saber";
  if (value <= 5) return "Longsword";
  if (value <= 6) return "Claymore";
  if (value <= 8) return "Runeblade";
  return "Mythril Blade";
}

function shieldName(value: number): string {
  if (value <= 2) return "Buckler";
  if (value <= 3) return "Round Shield";
  if (value <= 4) return "Kite Shield";
  if (value <= 5) return "Tower Shield";
  return "Aegis";
}

function potionName(value: number): string {
  if (value <= 3) return "Small Potion";
  if (value <= 5) return "Healing Potion";
  if (value <= 7) return "Greater Potion";
  return "Elixir";
}

function goldName(value: number): string {
  if (value <= 2) return "Loose Coins";
  if (value <= 5) return "Coin Pouch";
  if (value <= 9) return "Treasure Chest";
  return "Ancient Relic";
}

const RELIC_NAMES: Record<RelicKey, string> = {
  ancient_amulet:  "Ancient Amulet",
  warriors_crest:  "Warrior's Crest",
  shield_rune:     "Shield Rune",
  thiefs_ring:     "Thief's Ring",
  survivors_charm: "Survivor's Charm"
};

export const ALL_ABILITIES: { key: AbilityKey; name: string; desc: string }[] = [
  { key: "double_gold",  name: "Double Pockets",  desc: "Gold cards give double gold." },
  { key: "first_aid",   name: "First Aid",        desc: "Start each run with +2 max HP and +2 HP." },
  { key: "steel_blade", name: "Steel Blade",      desc: "Start with a weapon (ATK 4) equipped." },
  { key: "buckler",     name: "Buckler",           desc: "Start with a shield (DEF 3) equipped." },
  { key: "scavenger",   name: "Scavenger",         desc: "Reserved for future loadouts." }
];

function scenarioValues(scenario: DailyScenario | undefined) {
  switch (scenario) {
    // Monday — beginner friendly
    case "easy":
      return {
        monsters: [4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 11],
        weapons:  [5, 6, 7, 8, 9, 10],
        shields:  [4, 5, 6, 7],
        potions:  [5, 5, 7, 7, 10, 10],
        gold:     [2, 3, 5, 5, 7, 9]
      };
    // Tuesday — tricky decisions
    case "traps":
      return {
        monsters: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
        weapons:  [4, 6, 8, 10, 12],
        shields:  [3, 5, 7],
        potions:  [5, 7, 7, 10],
        gold:     [2, 3, 5, 7, 9, 12]
      };
    // Wednesday — gold focus
    case "gold":
      return {
        monsters: [5, 6, 7, 8, 9, 10, 11, 12, 14],
        weapons:  [4, 6, 8, 10],
        shields:  [3, 5, 7],
        potions:  [5, 7, 10],
        gold:     [3, 5, 7, 7, 9, 9, 12, 12, 15, 15, 18]
      };
    // Thursday — many tough monsters
    case "monster":
      return {
        monsters: [6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16],
        weapons:  [5, 7, 9, 11, 13],
        shields:  [5, 7, 9],
        potions:  [5, 7, 10, 10],
        gold:     [2, 3, 5, 7]
      };
    // Friday — high-risk high-reward
    case "risk":
      return {
        monsters: [5, 8, 10, 12, 15, 18],
        weapons:  [4, 9, 14],
        shields:  [5, 10],
        potions:  [7, 10],
        gold:     [3, 5, 7, 9, 12, 15, 18, 20]
      };
    // Saturday — near-impossible
    case "hard":
      return {
        monsters: [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18],
        weapons:  [6, 8, 10, 12, 14],
        shields:  [5, 7, 9, 11],
        potions:  [7, 10, 10, 10],
        gold:     [2, 3, 5, 7, 9]
      };
    // Sunday — chaos
    case "chaos":
      return {
        monsters: [4, 7, 9, 12, 15, 18, 22],
        weapons:  [3, 7, 14, 18],
        shields:  [3, 8, 14],
        potions:  [3, 5, 10],
        gold:     [2, 5, 10, 15, 25]
      };
    default:
      // 16 monsters + specials, 8 weapons, 7 shields, 7 potions, 8 gold + traps + relics
      return {
        monsters: [4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 12, 14, 16],
        weapons:  [3, 3, 4, 5, 6, 7, 9, 11],
        shields:  [2, 3, 3, 4, 5, 6, 8],
        potions:  [3, 4, 5, 6, 7, 9, 10],
        gold:     [2, 2, 3, 3, 5, 5, 7, 9]
      };
  }
}

export function buildDungeonDeck(seed: number, scenario?: DailyScenario): Card[] {
  const cards: Card[] = [];
  let n = 0;

  const values = scenarioValues(scenario);

  // Standard monsters
  for (const hp of values.monsters) {
    cards.push({ id: id("m", ++n), type: "monster", hp, maxHp: hp, name: monsterName(hp) });
  }

  // Special monsters (only for non-daily/non-scenario runs)
  if (!scenario) {
    // Armored skeleton — armor 2 (reduces weapon damage by 2)
    cards.push({ id: id("m", ++n), type: "monster", hp: 7, maxHp: 7, name: "Skeleton", armor: 2 });
    // Armored stone golem — armor 3 (tanky)
    cards.push({ id: id("m", ++n), type: "monster", hp: 10, maxHp: 10, name: "Stone Golem", armor: 3 });
    // Venomous viper — poisons player when tanked
    cards.push({ id: id("m", ++n), type: "monster", hp: 5, maxHp: 5, name: "Viper", poison: true });
    // Plague rat — poisons player when tanked, low HP
    cards.push({ id: id("m", ++n), type: "monster", hp: 3, maxHp: 3, name: "Plague Rat", poison: true });
    // Berserker orc — deals +3 damage when below 50% HP
    cards.push({ id: id("m", ++n), type: "monster", hp: 9, maxHp: 9, name: "Berserker", berserker: true });
    // Shadow — armored AND berserker
    cards.push({ id: id("m", ++n), type: "monster", hp: 8, maxHp: 8, name: "Shadow", armor: 1, berserker: true });
  }

  for (const value of values.weapons) {
    cards.push({ id: id("w", ++n), type: "weapon", value, name: weaponName(value) });
  }

  for (const value of values.shields) {
    cards.push({ id: id("s", ++n), type: "shield", value, name: shieldName(value) });
  }

  for (const value of values.potions) {
    cards.push({ id: id("p", ++n), type: "potion", value, name: potionName(value) });
  }

  for (const value of values.gold) {
    cards.push({ id: id("g", ++n), type: "gold", value, name: goldName(value) });
  }

  // Traps (only for non-daily/non-scenario runs)
  if (!scenario) {
    cards.push({ id: id("t", ++n), type: "trap", damage: 3, name: "Spike Trap" });
    cards.push({ id: id("t", ++n), type: "trap", damage: 1, poison: 3, name: "Envenomed Trap" });
    cards.push({ id: id("t", ++n), type: "trap", damage: 5, name: "Darkness Trap" });
  }

  // Relics (only for non-daily/non-scenario runs)
  if (!scenario) {
    const relicPool: RelicKey[] = [
      "ancient_amulet", "warriors_crest", "shield_rune", "thiefs_ring", "survivors_charm"
    ];
    // Pick 3 random relics based on seed (before shuffle)
    const rand = mulberry32(seed >>> 0);
    const shuffledRelics = [...relicPool];
    shuffleInPlace(shuffledRelics, rand);
    for (const key of shuffledRelics.slice(0, 3)) {
      cards.push({ id: id("r", ++n), type: "relic", key, name: RELIC_NAMES[key] });
    }
  }

  const rand = mulberry32(seed >>> 0);
  shuffleInPlace(cards, rand);
  return cards;
}

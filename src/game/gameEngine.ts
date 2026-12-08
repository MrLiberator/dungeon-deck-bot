import type { AbilityKey, AccessoryBonuses, CharacterClass, DailyScenario, GameMsg, InventoryAction, RunState } from "./types.js";
import { ALL_ABILITIES, buildDungeonDeck } from "./deck.js";
import { startFirstRound, pushLog } from "./roundManager.js";
import { canPickIndex, getCardActions, getInventoryActions, getVisibleCard, monsterIndexes } from "./actionHandler.js";
import {
  flushVisible,
  replaceInventoryWithVisibleCard,
  resolveCardAction,
  resolveCardActionWithSacrifice,
  resolveInventoryAction,
  resolveInventoryActionWithSacrifice,
  useAbility
} from "./cardResolver.js";

function nowRunId() {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function newRun(
  seed: number,
  abilities: AbilityKey[] = [],
  scenario?: DailyScenario,
  isDaily?: boolean,
  isAbyss?: boolean,
  characterClass?: CharacterClass,
  accessoryBonuses?: AccessoryBonuses
): RunState {
  let maxHp = 20;
  let hp = 20;

  if (abilities.includes("first_aid")) {
    maxHp += 2;
    hp += 2;
  }

  // Class HP bonuses
  if (characterClass === "warrior")  { maxHp += 4; hp += 4; }
  if (characterClass === "mage")     { maxHp += 2; hp += 2; }

  // Accessory HP bonus (Vitality Amulet)
  if (accessoryBonuses?.hpBonus) {
    maxHp += accessoryBonuses.hpBonus;
    hp += accessoryBonuses.hpBonus;
  }

  let inventoryLimit = 3;
  if (characterClass === "warrior")  inventoryLimit = 2;
  if (characterClass === "rogue")    inventoryLimit = 4;

  // Starting equipment
  let weaponSlot = abilities.includes("steel_blade") ? { value: 4, name: "Steel Blade (4)" } : undefined;
  let shieldSlot = abilities.includes("buckler")     ? { value: 3, name: "Buckler (3)" }      : undefined;

  if (characterClass === "warrior" && !weaponSlot) {
    weaponSlot = { value: 3, name: "Shortsword" };
  }
  if (characterClass === "defender" && !shieldSlot) {
    shieldSlot = { value: 3, name: "Round Shield" };
  }

  const state: RunState = {
    runId: nowRunId(),
    maxHp,
    hp,
    gold: 0,
    weaponSlot,
    shieldSlot,
    inventory: [],
    inventoryLimit,
    deck: buildDungeonDeck(seed >>> 0, scenario),
    visible: [],
    discard: [],
    depth: 0,
    round: 0,
    isDead: false,
    isWon: false,
    log: [],
    abilities,
    usedAbilities: [],
    buffs: {},
    runStats: { damageTakenTotal: 0, damageDealtTotal: 0, goldEarnedFromSelling: 0 },
    hintUsedCount: 0,
    autoPlayUsed: false,
    isDaily: isDaily ?? false,
    dailyScenario: scenario,
    isAbyss: isAbyss ?? false,
    abyssCycle: isAbyss ? 1 : undefined,
    abyssSeed: isAbyss ? seed : undefined,
    characterClass,
    accessoryBonuses
  };

  pushLog(state, "events.enterDungeon", { hp: state.hp, maxHp: state.maxHp });
  if (characterClass) {
    pushLog(state, "events.classChosen", { class: characterClass });
  }
  startFirstRound(state);
  return state;
}

export function abilitiesCatalog() {
  return ALL_ABILITIES;
}

export function pickVisible(state: RunState, idx: number): { state: RunState; message: GameMsg } {
  if (!canPickIndex(state, idx)) return { state, message: { key: state.isDead || state.isWon ? "ui.runOver" : "ui.invalid" } };
  return { state, message: { key: "actions.chooseCardAction" } };
}

export {
  canPickIndex,
  flushVisible,
  getCardActions,
  getInventoryActions,
  getVisibleCard,
  monsterIndexes,
  replaceInventoryWithVisibleCard,
  resolveCardAction,
  resolveCardActionWithSacrifice,
  resolveInventoryAction,
  resolveInventoryActionWithSacrifice,
  useAbility
};

export function sellInventoryItem(state: RunState, idx: number): GameMsg {
  return resolveInventoryAction(state, idx, "sell");
}

export function drinkPotionFromInventory(state: RunState, idx: number): GameMsg {
  return resolveInventoryAction(state, idx, "potion_use" satisfies InventoryAction);
}

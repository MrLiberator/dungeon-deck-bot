import type { Card, CardAction, InventoryAction, InventoryItem, RunState } from "./types.js";

export function canPickIndex(state: RunState, idx: number): boolean {
  return !state.isDead && !state.isWon && idx >= 0 && idx < state.visible.length;
}

export function getVisibleCard(state: RunState, idx: number): Card | undefined {
  return canPickIndex(state, idx) ? state.visible[idx] : undefined;
}

export function monsterIndexes(state: RunState): number[] {
  return state.visible
    .map((card, index) => (card.type === "monster" ? index : -1))
    .filter((index) => index >= 0);
}

export function getCardActions(state: RunState, idx: number): CardAction[] {
  const card = getVisibleCard(state, idx);
  if (!card) return [];

  switch (card.type) {
    case "weapon":
      return ["equip", "sell", "store"];
    case "shield":
      return ["equip", "sell", "store"];
    case "monster":
      return state.weaponSlot ? ["monster_attack", "monster_tank"] : ["monster_tank"];
    case "potion":
      return ["potion_use", "store", "sell"];
    case "gold":
      return ["gold_take", "store"];
    case "ability":
      return [];
    case "trap":
      return ["trap_trigger"];
    case "relic":
      return ["relic_take"];
  }
}

export function getInventoryItem(state: RunState, idx: number): InventoryItem | undefined {
  return idx >= 0 && idx < state.inventory.length ? state.inventory[idx] : undefined;
}

export function getInventoryActions(state: RunState, idx: number): InventoryAction[] {
  const item = getInventoryItem(state, idx);
  if (!item || state.isDead || state.isWon) return [];

  switch (item.kind) {
    case "weapon":
      return ["equip", "sell"];
    case "shield":
      return ["equip", "sell"];
    case "potion":
      return ["potion_use", "sell"];
    case "gold":
      return ["gold_take", "sell"];
  }
}

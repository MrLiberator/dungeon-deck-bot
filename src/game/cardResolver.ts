import type { AbilityKey, Card, CardAction, EquipmentSlotKey, GameMsg, InventoryAction, InventoryItem, MonsterCard, RelicKey, RunState, TrapCard } from "./types.js";
import { advanceRoundIfNeeded, drawNewRound, pushLog } from "./roundManager.js";

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

function finishAction(state: RunState, message: GameMsg): GameMsg {
  advanceRoundIfNeeded(state);
  return message;
}

function invalid(): GameMsg {
  return { key: "ui.invalid" };
}

function canAct(state: RunState): boolean {
  return !state.isDead && !state.isWon;
}

function visibleCard(state: RunState, index: number): Card | undefined {
  return index >= 0 && index < state.visible.length ? state.visible[index] : undefined;
}

function visibleMonster(state: RunState, index: number): MonsterCard | undefined {
  const card = visibleCard(state, index);
  return card?.type === "monster" ? card : undefined;
}

function removeVisibleCards(state: RunState, indexes: number[]): void {
  const unique = [...new Set(indexes)].filter((idx) => idx >= 0 && idx < state.visible.length);
  unique.sort((a, b) => b - a);
  for (const idx of unique) {
    const [removed] = state.visible.splice(idx, 1);
    if (removed) state.discard.push(removed);
  }
}

function removeVisibleCardById(state: RunState, id: string): void {
  const index = state.visible.findIndex((card) => card.id === id);
  if (index >= 0) removeVisibleCards(state, [index]);
}

function itemFromCard(card: Card): InventoryItem | undefined {
  if (card.type === "weapon") return { kind: "weapon", value: card.value, name: card.name };
  if (card.type === "shield") return { kind: "shield", value: card.value, name: card.name };
  if (card.type === "potion") return { kind: "potion", value: card.value, name: card.name };
  if (card.type === "gold")   return { kind: "gold",   value: card.value, name: card.name };
  return undefined;
}

/** Sell value for non-gold items, respecting class/relic bonuses. */
function sellValue(value: number, state?: RunState): number {
  let mult = 0.5;
  if (state?.characterClass === "rogue")                              mult += 0.15;
  if (state?.buffs.relics?.includes("thiefs_ring"))                  mult += 0.25;
  return Math.max(1, Math.ceil(value * mult));
}

function cardSellValue(card: Card, state?: RunState): number {
  if (card.type === "gold") return card.value;
  if ("value" in card)      return sellValue(card.value, state);
  return 0;
}

function itemSellValue(item: InventoryItem, state?: RunState): number {
  if (item.kind === "gold") return item.value;
  return sellValue(item.value, state);
}

function hasFreeHand(state: RunState): boolean {
  return !state.weaponSlot || !state.shieldSlot;
}

function sacrificeEquipment(state: RunState, slot: EquipmentSlotKey): string | undefined {
  if (slot === "weapon") {
    const name = state.weaponSlot?.name;
    if (!name) return undefined;
    state.weaponSlot = undefined;
    pushLog(state, "events.sacrificeEquipment", { name });
    return name;
  }

  const name = state.shieldSlot?.name;
  if (!name) return undefined;
  state.shieldSlot = undefined;
  pushLog(state, "events.sacrificeEquipment", { name });
  return name;
}

function applyIncomingDamage(state: RunState, amount: number): { shieldBlock: number; hpDamage: number } {
  const greedPenalty = state.abilities.includes("greed") ? 2 : 0;
  const defenderReduce = state.characterClass === "defender" ? 1 : 0;
  let remaining = Math.max(0, amount + greedPenalty - defenderReduce);
  let shieldBlock = 0;

  if (remaining > 0 && state.shieldSlot && state.shieldSlot.value > 0) {
    const runeBonus = state.buffs.relics?.includes("shield_rune") ? 1 : 0;
    const accBonus = state.accessoryBonuses?.defBonus ?? 0;
    const shieldBonus = runeBonus + accBonus;
    const shieldCapacity = state.shieldSlot.value + shieldBonus;
    shieldBlock = Math.min(shieldCapacity, remaining);
    // Only degrade shield by actual shield value used (not bonus)
    const shieldDegrade = Math.min(state.shieldSlot.value, shieldBlock);
    state.shieldSlot.value -= shieldDegrade;
    remaining -= shieldBlock;
    if (state.shieldSlot.value <= 0) {
      state.shieldSlot = undefined;
      pushLog(state, "events.shieldBroken");
    }
  }

  const hpDamage = remaining;
  if (hpDamage > 0) {
    state.hp = clamp(state.hp - hpDamage, 0, state.maxHp);
  }

  // Survivor's Charm: once survive a killing blow with 1 HP
  if (state.hp <= 0 && state.buffs.relics?.includes("survivors_charm") && !state.buffs.survivorUsed) {
    state.hp = 1;
    state.buffs.survivorUsed = true;
    pushLog(state, "events.survivorCharm");
  }

  return { shieldBlock, hpDamage };
}

/** Weapon ATK bonus from relics/class/accessories. Does not modify stored weapon value. */
function weaponBonus(state: RunState): number {
  const relicBonus = state.buffs.relics?.includes("warriors_crest") ? 1 : 0;
  const accBonus = state.accessoryBonuses?.atkBonus ?? 0;
  return relicBonus + accBonus;
}

function strikeMonsterWithWeapon(
  state: RunState,
  monsterIndex: number,
  weapon: { value: number; name: string },
  onWeaponDestroyed: () => void
): GameMsg {
  const monster = visibleMonster(state, monsterIndex);
  if (!monster || weapon.value <= 0) return invalid();

  const monsterHpBefore = monster.hp;
  const weaponBefore = weapon.value;
  const bonus = weaponBonus(state);
  const effectiveWeapon = weaponBefore + bonus;

  // Armor reduces each weapon hit (reduces damage to monster)
  const armorVal = monster.armor ?? 0;
  const damageToMonster = Math.max(1, effectiveWeapon - armorVal);
  const hit = Math.min(damageToMonster, monsterHpBefore);
  state.runStats.damageDealtTotal += hit;

  // Effective monster "toughness" includes armor layer
  const effectiveMonsterHp = monsterHpBefore + armorVal;
  monster.hp = clamp(monster.hp - damageToMonster, 0, monster.maxHp);

  const weaponSurvives = effectiveWeapon > effectiveMonsterHp;
  if (weaponSurvives) {
    weapon.value = Math.max(0, weaponBefore - (monsterHpBefore + armorVal - bonus));
    if (weapon.value > 0) {
      pushLog(state, "events.weaponSurvived", { n: weapon.value });
    } else {
      onWeaponDestroyed();
      pushLog(state, "events.weaponDestroyed");
    }
  } else {
    onWeaponDestroyed();
    pushLog(state, "events.weaponDestroyed");
  }

  pushLog(state, "events.weaponStrike", {
    weapon: weapon.name,
    monster: monster.name,
    n: hit,
    hp: monster.hp
  });

  if (monster.hp <= 0) {
    removeVisibleCards(state, [monsterIndex]);
    pushLog(state, "events.monsterDefeated", { name: monster.name });
    // Rogue class: +1 gold per monster kill
    if (state.characterClass === "rogue") {
      state.gold += 1;
    }
  }

  return {
    key: "events.weaponStrike",
    vars: {
      weapon: weapon.name,
      monster: monster.name,
      n: hit,
      hp: monster.hp,
      weaponBefore,
      weaponAfter: weapon.value,
      defeated: monster.hp <= 0 ? 1 : 0
    }
  };
}

function attackMonsterWithEquippedWeapon(state: RunState, monsterIndex: number): GameMsg {
  if (!state.weaponSlot) return tankMonster(state, monsterIndex);
  const msg = strikeMonsterWithWeapon(state, monsterIndex, state.weaponSlot, () => {
    state.weaponSlot = undefined;
  });
  return finishAction(state, msg);
}

function tankMonster(state: RunState, monsterIndex: number): GameMsg {
  const monster = visibleMonster(state, monsterIndex);
  if (!monster) return invalid();

  let damage = monster.hp;
  // Berserker: +3 damage when below 50% HP
  if (monster.berserker && monster.hp < monster.maxHp / 2) {
    damage += 3;
  }
  // Armor: extra damage when tanked (spikes/weight)
  if (monster.armor) {
    damage += monster.armor;
  }

  const { shieldBlock, hpDamage } = applyIncomingDamage(state, damage);
  state.runStats.damageTakenTotal += hpDamage;
  monster.hp = 0;
  removeVisibleCards(state, [monsterIndex]);

  // Poison: apply poison rounds when tanking a poison monster
  if (monster.poison) {
    state.buffs.poisoned = (state.buffs.poisoned ?? 0) + 3;
    pushLog(state, "events.poisoned", { n: 3 });
  }

  // Rogue class: +1 gold per monster kill
  if (state.characterClass === "rogue") {
    state.gold += 1;
  }

  pushLog(state, "events.tankMonster", {
    name: monster.name,
    atk: damage,
    shieldBlock,
    dmg: hpDamage,
    hp: state.hp,
    maxHp: state.maxHp
  });

  return finishAction(state, {
    key: "events.tankMonster",
    vars: { name: monster.name, atk: damage, shieldBlock, dmg: hpDamage, hp: state.hp, maxHp: state.maxHp }
  });
}

function equipVisibleCard(state: RunState, index: number, sacrificeSlot?: EquipmentSlotKey): GameMsg {
  const card = visibleCard(state, index);
  if (!card) return invalid();

  if (card.type === "weapon") {
    if (state.weaponSlot) {
      if (sacrificeSlot !== "weapon") return { key: "events.needSacrifice" };
      sacrificeEquipment(state, "weapon");
    }
    state.weaponSlot = { value: card.value, name: card.name };
    removeVisibleCards(state, [index]);
    pushLog(state, "events.equipWeapon", { name: card.name });
    return finishAction(state, { key: "events.equipWeapon", vars: { name: card.name } });
  }

  if (card.type === "shield") {
    if (state.shieldSlot) {
      if (sacrificeSlot !== "shield") return { key: "events.needSacrifice" };
      sacrificeEquipment(state, "shield");
    }
    state.shieldSlot = { value: card.value, name: card.name };
    removeVisibleCards(state, [index]);
    pushLog(state, "events.equipShield", { name: card.name });
    return finishAction(state, { key: "events.equipShield", vars: { name: card.name } });
  }

  return invalid();
}

function sellVisibleCard(state: RunState, index: number): GameMsg {
  const card = visibleCard(state, index);
  if (!card || card.type === "monster" || card.type === "ability" || card.type === "trap" || card.type === "relic") return invalid();
  const gained = cardSellValue(card, state);
  state.gold += gained;
  if (card.type !== "gold") state.runStats.goldEarnedFromSelling += gained;
  removeVisibleCards(state, [index]);
  pushLog(state, "events.soldItem", { name: card.name, n: gained });
  return finishAction(state, { key: "events.soldItem", vars: { name: card.name, n: gained } });
}

function storeVisibleCard(state: RunState, index: number): GameMsg {
  const card = visibleCard(state, index);
  const item = card ? itemFromCard(card) : undefined;
  if (!card || !item) return invalid();

  if (state.inventory.length >= state.inventoryLimit) {
    pushLog(state, "events.inventoryFull");
    return { key: "events.inventoryFull" };
  }

  state.inventory.push(item);
  removeVisibleCards(state, [index]);
  pushLog(state, "events.stashItem", { name: item.name, cur: state.inventory.length, max: state.inventoryLimit });
  return finishAction(state, { key: "events.stashItem", vars: { name: item.name, cur: state.inventory.length, max: state.inventoryLimit } });
}

export function replaceInventoryWithVisibleCard(state: RunState, cardIndex: number, inventoryIndex: number): GameMsg {
  if (!canAct(state)) return { key: "ui.runOver" };
  const card = visibleCard(state, cardIndex);
  const item = card ? itemFromCard(card) : undefined;
  if (!card || !item || inventoryIndex < 0 || inventoryIndex >= state.inventory.length) return invalid();

  const replaced = state.inventory[inventoryIndex]!;
  state.inventory[inventoryIndex] = item;
  removeVisibleCards(state, [cardIndex]);
  pushLog(state, "events.replacedInventory", { old: replaced.name, name: item.name });
  return finishAction(state, { key: "events.replacedInventory", vars: { old: replaced.name, name: item.name } });
}

function useVisiblePotion(state: RunState, index: number, sacrificeSlot?: EquipmentSlotKey): GameMsg {
  const card = visibleCard(state, index);
  if (!card || card.type !== "potion") return invalid();
  if (!hasFreeHand(state)) {
    if (!sacrificeSlot) return { key: "events.needFreeHandForPotion" };
    if (!sacrificeEquipment(state, sacrificeSlot)) return invalid();
  }

  const healMult = state.characterClass === "mage" ? 2 : 1;
  const before = state.hp;
  state.hp = clamp(state.hp + card.value * healMult, 0, state.maxHp);
  const actual = state.hp - before;
  removeVisibleCards(state, [index]);
  pushLog(state, "events.usePotion", { name: card.name, n: actual, hp: state.hp, maxHp: state.maxHp });
  return finishAction(state, { key: "events.usePotion", vars: { name: card.name, n: actual, hp: state.hp, maxHp: state.maxHp } });
}

function takeVisibleGold(state: RunState, index: number, sacrificeSlot?: EquipmentSlotKey): GameMsg {
  const card = visibleCard(state, index);
  if (!card || card.type !== "gold") return invalid();
  if (!hasFreeHand(state)) {
    if (!sacrificeSlot) return { key: "events.needFreeHandForGold" };
    if (!sacrificeEquipment(state, sacrificeSlot)) return invalid();
  }

  const mult = (state.abilities.includes("double_gold") || state.abilities.includes("greed")) ? 2 : 1;
  const luckMult = 1 + (state.accessoryBonuses?.goldMult ?? 0);
  const gained = Math.floor(card.value * mult * luckMult);
  state.gold += gained;
  removeVisibleCards(state, [index]);
  pushLog(state, "events.collectGold", { n: gained });
  return finishAction(state, { key: "events.collectGold", vars: { n: gained } });
}

function ignoreVisibleGold(state: RunState, index: number): GameMsg {
  const card = visibleCard(state, index);
  if (!card || card.type !== "gold") return invalid();
  removeVisibleCards(state, [index]);
  pushLog(state, "events.ignoreGold", { name: card.name });
  return finishAction(state, { key: "events.ignoreGold", vars: { name: card.name } });
}

/** Apply a relic's immediate or passive effect when picked up. */
function applyRelicPickup(state: RunState, key: RelicKey): void {
  if (!state.buffs.relics) state.buffs.relics = [];
  if (state.buffs.relics.includes(key)) return; // already have it
  state.buffs.relics.push(key);

  switch (key) {
    case "ancient_amulet":
      state.maxHp += 2;
      state.hp = Math.min(state.hp + 2, state.maxHp);
      break;
    // warriors_crest, shield_rune, thiefs_ring, survivors_charm are passive — no immediate effect
    default:
      break;
  }
}

function triggerTrap(state: RunState, index: number): GameMsg {
  const card = visibleCard(state, index);
  if (!card || card.type !== "trap") return invalid();
  const trap = card as TrapCard;

  const dmg = trap.damage;
  const { shieldBlock, hpDamage } = applyIncomingDamage(state, dmg);
  state.runStats.damageTakenTotal += hpDamage;

  // Poison trap adds poison rounds
  if (trap.poison && trap.poison > 0) {
    state.buffs.poisoned = (state.buffs.poisoned ?? 0) + trap.poison;
  }

  removeVisibleCards(state, [index]);
  pushLog(state, "events.trapTriggered", { name: trap.name, dmg: hpDamage, hp: state.hp, maxHp: state.maxHp });

  return finishAction(state, {
    key: "events.trapTriggered",
    vars: { name: trap.name, dmg: hpDamage, shieldBlock, hp: state.hp, maxHp: state.maxHp, poison: trap.poison ?? 0 }
  });
}

function takeRelic(state: RunState, index: number): GameMsg {
  const card = visibleCard(state, index);
  if (!card || card.type !== "relic") return invalid();

  const key = card.key;
  applyRelicPickup(state, key);
  removeVisibleCards(state, [index]);
  pushLog(state, "events.relicTaken", { name: card.name });

  return finishAction(state, { key: "events.relicTaken", vars: { name: card.name, key } });
}

export function resolveCardAction(state: RunState, cardIndex: number, action: CardAction, targetIndex?: number): GameMsg {
  if (!canAct(state)) return { key: "ui.runOver" };
  const card = visibleCard(state, cardIndex);
  if (!card) return invalid();

  switch (action) {
    case "weapon_use":
      return invalid();
    case "equip":
      return equipVisibleCard(state, cardIndex);
    case "sell":
      return sellVisibleCard(state, cardIndex);
    case "store":
      return storeVisibleCard(state, cardIndex);
    case "monster_attack":
      return attackMonsterWithEquippedWeapon(state, cardIndex);
    case "monster_tank":
      return tankMonster(state, cardIndex);
    case "potion_use":
      return useVisiblePotion(state, cardIndex);
    case "gold_take":
      return takeVisibleGold(state, cardIndex);
    case "gold_ignore":
      return ignoreVisibleGold(state, cardIndex);
    case "trap_trigger":
      return triggerTrap(state, cardIndex);
    case "relic_take":
      return takeRelic(state, cardIndex);
  }
}

export function resolveCardActionWithSacrifice(
  state: RunState,
  cardIndex: number,
  action: "equip" | "gold_take" | "potion_use",
  sacrificeSlot: EquipmentSlotKey
): GameMsg {
  if (!canAct(state)) return { key: "ui.runOver" };
  if (action === "equip")      return equipVisibleCard(state, cardIndex, sacrificeSlot);
  if (action === "potion_use") return useVisiblePotion(state, cardIndex, sacrificeSlot);
  return takeVisibleGold(state, cardIndex, sacrificeSlot);
}

// ── Inventory actions ─────────────────────────────────────────────────────────

function useInventoryWeapon(state: RunState, inventoryIndex: number, monsterIndex: number): GameMsg {
  const item = state.inventory[inventoryIndex];
  if (!item || item.kind !== "weapon") return invalid();
  const monster = visibleMonster(state, monsterIndex);
  if (!monster) return invalid();

  const msg = strikeMonsterWithWeapon(state, monsterIndex, item, () => {
    state.inventory.splice(inventoryIndex, 1);
  });
  return finishAction(state, msg);
}

function equipInventoryItem(state: RunState, inventoryIndex: number, sacrificeSlot?: EquipmentSlotKey): GameMsg {
  const item = state.inventory[inventoryIndex];
  if (!item || item.kind === "potion") return invalid();

  if (item.kind === "weapon") {
    if (state.weaponSlot) {
      if (sacrificeSlot !== "weapon") return { key: "events.needSacrifice" };
      sacrificeEquipment(state, "weapon");
    }
    state.inventory.splice(inventoryIndex, 1);
    state.weaponSlot = { value: item.value, name: item.name };
    pushLog(state, "events.equipWeapon", { name: item.name });
    return { key: "events.equipWeapon", vars: { name: item.name } };
  }

  if (state.shieldSlot) {
    if (sacrificeSlot !== "shield") return { key: "events.needSacrifice" };
    sacrificeEquipment(state, "shield");
  }
  state.inventory.splice(inventoryIndex, 1);
  state.shieldSlot = { value: item.value, name: item.name };
  pushLog(state, "events.equipShield", { name: item.name });
  return { key: "events.equipShield", vars: { name: item.name } };
}

function sellInventoryItemInternal(state: RunState, inventoryIndex: number): GameMsg {
  const item = state.inventory[inventoryIndex];
  if (!item) return invalid();

  state.inventory.splice(inventoryIndex, 1);
  const gained = itemSellValue(item, state);
  state.gold += gained;
  if (item.kind !== "gold") state.runStats.goldEarnedFromSelling += gained;
  pushLog(state, "events.soldItem", { name: item.name, n: gained });
  return { key: "events.soldItem", vars: { name: item.name, n: gained } };
}

function useInventoryPotion(state: RunState, inventoryIndex: number, sacrificeSlot?: EquipmentSlotKey): GameMsg {
  const item = state.inventory[inventoryIndex];
  if (!item || item.kind !== "potion") return { key: "events.notPotion" };
  if (!hasFreeHand(state)) {
    if (!sacrificeSlot) return { key: "events.needFreeHandForPotion" };
    if (!sacrificeEquipment(state, sacrificeSlot)) return invalid();
  }

  state.inventory.splice(inventoryIndex, 1);
  const healMult = state.characterClass === "mage" ? 2 : 1;
  const before = state.hp;
  state.hp = clamp(state.hp + item.value * healMult, 0, state.maxHp);
  const actual = state.hp - before;
  pushLog(state, "events.usePotion", { name: item.name, n: actual, hp: state.hp, maxHp: state.maxHp });
  return { key: "events.usePotion", vars: { name: item.name, n: actual, hp: state.hp, maxHp: state.maxHp } };
}

function takeInventoryGold(state: RunState, inventoryIndex: number, sacrificeSlot?: EquipmentSlotKey): GameMsg {
  const item = state.inventory[inventoryIndex];
  if (!item || item.kind !== "gold") return invalid();
  if (!hasFreeHand(state)) {
    if (!sacrificeSlot) return { key: "events.needFreeHandForGold" };
    if (!sacrificeEquipment(state, sacrificeSlot)) return invalid();
  }

  state.inventory.splice(inventoryIndex, 1);
  const mult = (state.abilities.includes("double_gold") || state.abilities.includes("greed")) ? 2 : 1;
  const luckMult = 1 + (state.accessoryBonuses?.goldMult ?? 0);
  const gained = Math.floor(item.value * mult * luckMult);
  state.gold += gained;
  pushLog(state, "events.collectGold", { n: gained });
  return { key: "events.collectGold", vars: { n: gained } };
}

export function resolveInventoryAction(state: RunState, inventoryIndex: number, action: InventoryAction, targetIndex?: number): GameMsg {
  if (!canAct(state)) return { key: "ui.runOver" };
  if (inventoryIndex < 0 || inventoryIndex >= state.inventory.length) return { key: "events.invalidInvSlot" };

  switch (action) {
    case "weapon_use":
      return invalid();
    case "equip":
      return equipInventoryItem(state, inventoryIndex);
    case "sell":
      return sellInventoryItemInternal(state, inventoryIndex);
    case "potion_use":
      return useInventoryPotion(state, inventoryIndex);
    case "gold_take":
      return takeInventoryGold(state, inventoryIndex);
  }
}

export function flushVisible(state: RunState): GameMsg {
  if (!canAct(state)) return { key: "ui.runOver" };
  if (state.visible.length === 0) return invalid();
  if (state.deck.length === 0) return invalid();

  const cost = 4;
  const hpBeforeFlush = state.hp;
  state.hp = Math.max(0, state.hp - cost);
  state.runStats.damageTakenTotal += hpBeforeFlush - state.hp;

  // Survivor's Charm: prevent death from flush
  if (state.hp <= 0 && state.buffs.relics?.includes("survivors_charm") && !state.buffs.survivorUsed) {
    state.hp = 1;
    state.buffs.survivorUsed = true;
    pushLog(state, "events.survivorCharm");
  }

  const flushed = state.visible.splice(0);
  state.deck.push(...flushed);

  pushLog(state, "events.flush", { cost, hp: state.hp, maxHp: state.maxHp });

  if (state.hp <= 0) {
    state.hp = 0;
    state.isDead = true;
    pushLog(state, "game.youDied");
    return { key: "events.flush", vars: { cost, hp: state.hp, maxHp: state.maxHp } };
  }

  drawNewRound(state);
  return { key: "events.flush", vars: { cost, hp: state.hp, maxHp: state.maxHp } };
}

export function resolveInventoryActionWithSacrifice(
  state: RunState,
  inventoryIndex: number,
  action: "equip" | "potion_use" | "gold_take",
  sacrificeSlot: EquipmentSlotKey
): GameMsg {
  if (!canAct(state)) return { key: "ui.runOver" };
  if (inventoryIndex < 0 || inventoryIndex >= state.inventory.length) return { key: "events.invalidInvSlot" };
  if (action === "equip")      return equipInventoryItem(state, inventoryIndex, sacrificeSlot);
  if (action === "potion_use") return useInventoryPotion(state, inventoryIndex, sacrificeSlot);
  return takeInventoryGold(state, inventoryIndex, sacrificeSlot);
}

function markUsed(state: RunState, key: AbilityKey): void {
  if (!state.usedAbilities.includes(key)) state.usedAbilities.push(key);
}

export function useAbility(state: RunState, key: AbilityKey, targetIndex?: number): GameMsg {
  if (!canAct(state)) return { key: "ui.runOver" };
  if (!state.abilities.includes(key)) return invalid();
  if (state.usedAbilities.includes(key)) return { key: "ui.abilityUsed" };

  switch (key) {
    case "shield_bash": {
      if (!state.shieldSlot) return { key: "ui.invalid" };
      const monster = visibleMonster(state, targetIndex ?? -1);
      if (!monster) return invalid();
      const shieldVal = state.shieldSlot.value;
      const shieldName = state.shieldSlot.name;
      const bashDmg = Math.min(shieldVal, monster.hp);
      state.shieldSlot = undefined;
      monster.hp = clamp(monster.hp - shieldVal, 0, monster.maxHp);
      state.runStats.damageDealtTotal += bashDmg;
      if (monster.hp <= 0) {
        removeVisibleCards(state, [targetIndex!]);
        pushLog(state, "events.monsterDefeated", { name: monster.name });
        if (state.characterClass === "rogue") state.gold += 1;
      }
      pushLog(state, "events.sacrificeEquipment", { name: shieldName });
      markUsed(state, key);
      const msg: GameMsg = { key: "ability.shieldBash", vars: { n: shieldVal, monster: monster.name, hp: monster.hp } };
      return finishAction(state, msg);
    }

    case "redraw": {
      if (state.visible.length === 0) return invalid();
      state.visible.splice(0);
      drawNewRound(state);
      markUsed(state, key);
      return finishAction(state, { key: "ability.redraw" });
    }

    case "peek": {
      if (state.deck.length === 0) return invalid();
      state.buffs.peekActive = Math.min(2, state.deck.length);
      markUsed(state, key);
      return { key: "ability.peek", vars: { n: state.buffs.peekActive } };
    }

    case "swap": {
      if (state.visible.length === 0 || state.deck.length === 0) return invalid();
      const visIdx = Math.floor(Math.random() * state.visible.length);
      const deckIdx = Math.floor(Math.random() * state.deck.length);
      const fromDeck = state.deck[deckIdx]!;
      const fromTable = state.visible[visIdx]!;
      state.deck[deckIdx] = fromTable;
      state.visible[visIdx] = fromDeck;
      markUsed(state, key);
      return finishAction(state, { key: "ability.swap", vars: { card: fromDeck.name } });
    }

    default:
      return invalid();
  }
}

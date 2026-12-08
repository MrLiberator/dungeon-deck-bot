import type { Card, GameMsg, InventoryItem, RelicKey, RunState } from "./types.js";
import type { Translate } from "../i18n/index.js";

export function cleanName(name: string): string {
  return name.replace(/\s*\([^)]+\)\s*/g, "").trim();
}

const CARD_NAME_KEYS: Record<string, string> = {
  "Imp": "cards.imp", "Ghoul": "cards.ghoul", "Wraith": "cards.wraith",
  "Banshee": "cards.banshee", "Oni": "cards.oni", "Demon": "cards.demon",
  "Minotaur": "cards.minotaur", "Chimera": "cards.chimera",
  "Dragon": "cards.dragon", "Titan": "cards.titan",
  // Special monsters
  "Skeleton": "cards.skeleton", "Stone Golem": "cards.stoneGolem",
  "Viper": "cards.viper", "Plague Rat": "cards.plagueRat",
  "Berserker": "cards.berserker", "Shadow": "cards.shadow",
  // Weapons
  "Dagger": "cards.dagger", "Shortsword": "cards.shortsword",
  "Saber": "cards.saber", "Longsword": "cards.longsword",
  "Claymore": "cards.claymore", "Runeblade": "cards.runeblade",
  "Mythril Blade": "cards.mythrilBlade",
  // Shields
  "Buckler": "cards.buckler", "Round Shield": "cards.roundShield",
  "Kite Shield": "cards.kiteShield", "Tower Shield": "cards.towerShield",
  "Aegis": "cards.aegis",
  // Potions
  "Small Potion": "cards.smallPotion", "Healing Potion": "cards.healingPotion",
  "Greater Potion": "cards.greaterPotion", "Elixir": "cards.elixir",
  // Gold
  "Loose Coins": "cards.looseCoins", "Coin Pouch": "cards.coinPouch",
  "Treasure Chest": "cards.treasureChest", "Ancient Relic": "cards.ancientRelic",
  // Traps
  "Spike Trap": "cards.spikeTrap", "Envenomed Trap": "cards.envenenomTrap",
  "Darkness Trap": "cards.darknessTrap",
  // Relics
  "Ancient Amulet": "cards.ancientAmulet", "Warrior's Crest": "cards.warriorsCrest",
  "Shield Rune": "cards.shieldRune", "Thief's Ring": "cards.thiefsRing",
  "Survivor's Charm": "cards.survivorsCharm"
};

function tName(name: string, t: Translate): string {
  const base = cleanName(name);
  const key = CARD_NAME_KEYS[base];
  if (!key) return base;
  const result = t(key);
  return result !== key ? result : base;
}

function cardStat(c: Card): string {
  switch (c.type) {
    case "monster": return "❤️HP";
    case "weapon":  return "⚔️ATK";
    case "shield":  return "🛡DEF";
    case "potion":  return "❤️HP";
    default: return "";
  }
}

function itemStat(item: InventoryItem): string {
  switch (item.kind) {
    case "weapon": return "⚔️ATK";
    case "shield": return "🛡DEF";
    case "potion": return "❤️HP";
    default: return "";
  }
}

export function shortCard(c: Card): string {
  switch (c.type) {
    case "monster": {
      const tags: string[] = [];
      if (c.armor)     tags.push(`🛡${c.armor}`);
      if (c.poison)    tags.push("☠️");
      if (c.berserker) tags.push("🔥");
      return `👹 ${c.hp}${tags.length ? " " + tags.join("") : ""}`;
    }
    case "weapon":  return `⚔️ ${c.value}`;
    case "shield":  return `🛡 ${c.value}`;
    case "potion":  return `🧪 +${c.value}`;
    case "gold":    return `💰 ${c.value}`;
    case "ability": return `✨ ${c.name}`;
    case "trap":    return `⚠️ -${c.damage}${c.poison ? "☠️" : ""}`;
    case "relic":   return `💎`;
  }
}

export function shortInventoryItem(item: InventoryItem): string {
  switch (item.kind) {
    case "weapon": return `⚔️ ${item.value}`;
    case "shield": return `🛡 ${item.value}`;
    case "potion": return `🧪 +${item.value}`;
    case "gold":   return `💰 ${item.value}`;
  }
}

export function cardDisplayLine(c: Card, t: Translate): string {
  const stat = cardStat(c);
  const name = tName(c.name, t);

  if (c.type === "monster") {
    const tags: string[] = [];
    if (c.armor)     tags.push(`🛡${c.armor}`);
    if (c.poison)    tags.push("☠️");
    if (c.berserker) tags.push("🔥");
    return `👹 ${c.hp}${stat ? ` ${stat}` : ""} ${name}${tags.length ? " " + tags.join("") : ""}`;
  }

  if (c.type === "trap") {
    const poison = c.poison ? `+☠️×${c.poison}` : "";
    return `⚠️ -${c.damage}HP${poison} ${name}`;
  }

  if (c.type === "relic") {
    let desc = "";
    try { desc = t(`relics.${c.key}`); } catch { desc = ""; }
    return `💎 ${name}${desc ? " — " + desc : ""}`;
  }

  return `${shortCard(c)}${stat ? ` ${stat}` : ""} ${name}`;
}

export function itemDisplayLine(item: InventoryItem, t: Translate): string {
  const stat = itemStat(item);
  const name = tName(item.name, t);
  return `${shortInventoryItem(item)}${stat ? ` ${stat}` : ""} ${name}`;
}

function inventoryText(state: RunState, t: Translate): string {
  if (state.inventory.length === 0) return "—";
  return state.inventory.map((item, i) => `[${i + 1}] ${itemDisplayLine(item, t)}`).join("  ");
}

function tableText(state: RunState, t: Translate): string {
  return state.visible.map((card, i) => `[${i + 1}] ${cardDisplayLine(card, t)}`).join("\n");
}

const RELIC_EMOJIS: Record<RelicKey, string> = {
  ancient_amulet:  "💜",
  warriors_crest:  "⚔️",
  shield_rune:     "🛡",
  thiefs_ring:     "💍",
  survivors_charm: "🌟"
};

const CLASS_EMOJIS: Record<string, string> = {
  warrior:  "⚔️",
  rogue:    "🗡",
  mage:     "🔮",
  defender: "🛡"
};

export function renderStateText(state: RunState): string {
  const passthrough: Translate = (k) => k;
  return renderStateTextI18n(state, passthrough);
}

export function renderStateTextI18n(state: RunState, t: Translate, opts?: { groupBonusPct?: number }): string {
  const weapon = state.weaponSlot ? state.weaponSlot.value : "—";
  const shield = state.shieldSlot ? state.shieldSlot.value : "—";
  const prompt = state.isDead || state.isWon ? t("screen.afterGamePrompt") : t("screen.chooseCard");
  const deckCount = state.deck.length;
  const bonusSuffix = opts?.groupBonusPct ? `   🟢 +${opts.groupBonusPct}%` : "";

  const titleLine = state.isAbyss
    ? `${t("screen.abyssTitle")}  ·  ${t("screen.abyssCycle", { n: state.abyssCycle ?? 1 })}  💰 **${state.gold}**${bonusSuffix}`
    : state.isDaily
    ? `${t("screen.dailyTitle")}  💰 **${state.gold}**${bonusSuffix}`
    : `${t("screen.title")}  💰 **${state.gold}**${bonusSuffix}`;

  const scenarioLine = state.isDaily && state.dailyScenario
    ? `${t("screen.scenarioLabel")}: _${t(`scenarios.${state.dailyScenario}`)}_\n`
    : "";

  // Class indicator line
  const classLine = state.characterClass
    ? `${CLASS_EMOJIS[state.characterClass] ?? ""} _${t(`classes.${state.characterClass}.name`)}_\n`
    : "";

  // Active relics display
  const relicKeys = state.buffs?.relics ?? [];
  const relicLine = relicKeys.length > 0
    ? `💎 ${relicKeys.map((k) => `${RELIC_EMOJIS[k] ?? ""}${k}`).join(" · ")}\n`
    : "";

  // Poison status
  const poisonLine = state.buffs?.poisoned && state.buffs.poisoned > 0
    ? `☠️ ${t("screen.poisoned", { n: state.buffs.poisoned })}\n`
    : "";

  const peekLines =
    state.buffs?.peekActive && state.deck.length > 0
      ? `\n👁 ${t("screen.peekLabel")}:\n${state.deck
          .slice(0, state.buffs.peekActive)
          .map((c, i) => `  ${i + 1}. ${cardDisplayLine(c, t)}`)
          .join("\n")}\n`
      : "";

  return (
    `${titleLine}\n${scenarioLine}${classLine}` +
    `⚔️ **${weapon}**   ❤️ HP: **${state.hp}/${state.maxHp}**   🛡 **${shield}**\n` +
    `📚 ${t("screen.cardsLeft")}: **${deckCount}**\n` +
    `${relicLine}${poisonLine}\n` +
    `🎒 ${t("screen.inventory")}: ${inventoryText(state, t)}\n\n` +
    `🃏 **${t("screen.table")}**\n` +
    `${tableText(state, t) || t("screen.empty")}\n` +
    `${peekLines}\n` +
    `${prompt}`
  );
}

export function renderActionFeedbackI18n(message: GameMsg | undefined, t: Translate): string {
  if (!message) return "";
  const v = message.vars ?? {};

  switch (message.key) {
    case "events.weaponStrike": {
      const defeated = Number(v.defeated ?? 0) === 1;
      const weapon = tName(String(v.weapon ?? t("game.weapon")), t);
      const monster = tName(String(v.monster ?? ""), t);
      const before = Number(v.weaponBefore ?? 0);
      const after = Number(v.weaponAfter ?? 0);
      const hp = Number(v.hp ?? 0);
      return [
        `⚔️ ${t("feedback.attack")} 👹 ${monster}`,
        `"${weapon}": ${before} → ${after}`,
        defeated ? t("feedback.monsterDefeated") : `${t("feedback.monsterHp")}: ${hp}`
      ].join("\n");
    }
    case "events.tankMonster":
      return [
        `🛡 ${t("feedback.tank")} 👹 ${tName(String(v.name ?? ""), t)}`,
        `🛡 ${v.shieldBlock ?? 0}  |  ❤️ -${v.dmg ?? 0}`,
        `HP: ${v.hp ?? 0}/${v.maxHp ?? 0}`
      ].join("\n");
    case "events.usePotion":
      return `🧪 ${t("feedback.potion")}: +${v.n ?? 0} HP\nHP: ${v.hp ?? 0}/${v.maxHp ?? 0}`;
    case "events.collectGold":
      return `💰 ${t("feedback.gold")}: +${v.n ?? 0}`;
    case "events.equipWeapon":
      return `⚔️ ${t("feedback.equip")}: ${tName(cleanName(String(v.name ?? "")), t)}`;
    case "events.equipShield":
      return `🛡 ${t("feedback.equip")}: ${tName(cleanName(String(v.name ?? "")), t)}`;
    case "events.stashItem":
      return `🎒 ${t("feedback.store")}: ${tName(cleanName(String(v.name ?? "")), t)}`;
    case "events.soldItem":
      return `💰 ${t("feedback.sell")}: ${tName(cleanName(String(v.name ?? "")), t)} (+${v.n ?? 0})`;
    case "events.replacedInventory":
      return `🎒 ${t("feedback.replace")}: ${tName(cleanName(String(v.old ?? "")), t)} → ${tName(cleanName(String(v.name ?? "")), t)}`;
    case "events.ignoreGold":
      return `❌ ${t("feedback.ignore")}: ${tName(cleanName(String(v.name ?? "")), t)}`;
    case "events.sacrificeEquipment":
      return `🕯 ${t("feedback.sacrifice")}: ${tName(cleanName(String(v.name ?? "")), t)}`;
    case "events.roundEnded":
      return `🔁 ${t("feedback.round")}`;
    case "events.needFreeHandForGold":
      return `✋ ${t("events.needFreeHandForGold")}`;
    case "events.needFreeHandForPotion":
      return `✋ ${t("events.needFreeHandForPotion")}`;
    case "events.flush":
      return `⚡ ${t("feedback.flush", { cost: v.cost ?? 4, hp: v.hp ?? 0, maxHp: v.maxHp ?? 0 })}`;
    case "ability.shieldBash":
      return `⚔️ ${t("feedback.shieldBash", { n: v.n ?? 0, monster: tName(String(v.monster ?? ""), t), hp: v.hp ?? 0 })}`;
    case "ability.redraw":
      return `🔄 ${t("feedback.redraw")}`;
    case "ability.peek":
      return `👁 ${t("feedback.peek", { n: v.n ?? 2 })}`;
    case "ability.swap":
      return `🔀 ${t("feedback.swap", { card: tName(String(v.card ?? ""), t) })}`;
    case "events.abyssNewCycle":
      return `🌀 ${t("feedback.abyssNewCycle", { n: v.n ?? 2 })}`;
    case "events.trapTriggered": {
      const nm = tName(cleanName(String(v.name ?? "")), t);
      const poison = Number(v.poison ?? 0);
      const poisonSuffix = poison > 0 ? ` ☠️×${poison}` : "";
      return `⚠️ ${t("feedback.trapTriggered", { name: nm, dmg: v.dmg ?? 0, hp: v.hp ?? 0, maxHp: v.maxHp ?? 0 })}${poisonSuffix}`;
    }
    case "events.relicTaken": {
      const nm = tName(cleanName(String(v.name ?? "")), t);
      let desc = "";
      try { desc = t(`relics.${v.key}`); } catch { desc = ""; }
      return `💎 ${t("feedback.relicTaken", { name: nm })}${desc ? "\n_" + desc + "_" : ""}`;
    }
    case "events.survivorCharm":
      return `🌟 ${t("feedback.survivorCharm")}`;
    case "events.poisonTick":
      return `☠️ ${t("feedback.poisonTick", { hp: v.hp ?? 0, maxHp: v.maxHp ?? 0 })}`;
    default:
      return t(message.key, message.vars);
  }
}

export function renderLastLogI18n(): string {
  return "";
}

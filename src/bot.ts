import "dotenv/config";
import { Telegraf, Markup } from "telegraf";
import type { Context } from "telegraf";
import type { AbilityKey, CardAction, CharacterClass, EquipmentSlotKey, InventoryAction, RunState } from "./game/types.js";
import {
  abilitiesCatalog,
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
} from "./game/engine.js";
import { renderActionFeedbackI18n, renderStateTextI18n, shortCard, shortInventoryItem, cardDisplayLine, itemDisplayLine } from "./game/render.js";
import { addAchievement, addStars, claimWeeklyReward, deductStars, deductTotalGold, gamblingMysteryBox, gamblingRoll, getActiveRun, getOrCreateSession, getUserLang, getUserStars, purchaseAbility, setGroupMessageId, setGroupRoundNum, setLastGroupId, setUserLang, startNewRun, toggleEquipAbility, upgradeAccessory } from "./store.js";
import { calcPackSize, computeHint, HINT_COST, HINT_LIMIT, runAutoPlay, AUTOPLAY_COST_DAILY, AUTOPLAY_COST_NORMAL } from "./services/premium.js";
import { initAdminLog, logBotStart, logNewUser, logStarsPurchase, logError } from "./services/adminLog.js";
import { makeTranslator } from "./i18n/index.js";
import { calculateGroupBonus, getChatLeaderboard } from "./services/leaderboards.js";
import { getUserNameMap } from "./services/names.js";
import { dailyScore, getDailyLeaderboard, getOrResetDaily } from "./services/daily.js";
import { createDuel, getDuel, setDuelAccepted, setDuelDeclined } from "./services/duels.js";
import { onRunFinished } from "./services/runTracker.js";
import { loadRuns, loadUsers } from "./storage/repo.js";
import { ACCESSORY_CATALOG, accessoryNextBonus, accessoryNextCost, MAX_EQUIPPED, PASSIVE_ABILITIES, SHOP_CATALOG } from "./services/shop.js";

const token = process.env.BOT_TOKEN;
if (!token) {
  throw new Error("Missing BOT_TOKEN. Put it in .env (see .env.example).");
}

type Ctx = Context;
type AnyCtx = any;

const bot = new Telegraf<Ctx>(token);

// ── Security: only the run owner can interact with game buttons ──────────────

const GAME_ACTION_PATTERN = /^(pick:|ca:|ct:|rep:|invsel:|ia:|it:|sac:|flush$|use_ability:|ability_target:|premium:|class_select:)/;

/** Pending class selection: userId → chosen class (before run starts) */
const pendingClass = new Map<number, CharacterClass>();

/** Maps group message_id → run owner userId, so we can verify who owns each pinned game message. */
const groupMessageOwner = new Map<number, number>();

bot.use(async (ctx, next) => {
  if (ctx.updateType !== "callback_query") return next();
  const data = (ctx.callbackQuery as any)?.data ?? "";
  if (!GAME_ACTION_PATTERN.test(data)) return next();

  const clickerId = ctx.from?.id;
  if (!clickerId) {
    await ctx.answerCbQuery("❌", { show_alert: false });
    return;
  }

  // Group chats: verify ownership via the message-id → owner map
  if (isGroupChat(ctx)) {
    const msgId = (ctx.callbackQuery as any)?.message?.message_id as number | undefined;
    const ownerId = msgId != null ? groupMessageOwner.get(msgId) : undefined;
    if (ownerId != null && ownerId !== clickerId) {
      const name = [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(" ").trim() || ctx.from?.username || "Хтось";
      await ctx.answerCbQuery(`🚫 ${name} — Не Тицяй!`, { show_alert: true });
      return;
    }
    return next();
  }

  // Private chat: check run ownership the old way
  const { meta } = getActiveRun(clickerId);
  if (meta?.ownerId !== undefined && meta.ownerId !== clickerId) {
    await ctx.answerCbQuery("Не тицяти 😡", { show_alert: true });
    return;
  }

  return next();
});

// ── AFK timeout (10 min idle → darkness consumes player, −5% account gold) ──

const AFK_MS = 10 * 60 * 1000;
const afkTimers = new Map<number, ReturnType<typeof setTimeout>>();

function scheduleAfk(ownerId: number): void {
  const prev = afkTimers.get(ownerId);
  if (prev) clearTimeout(prev);
  afkTimers.set(ownerId, setTimeout(() => void handleAfkTimeout(ownerId), AFK_MS));
}

function cancelAfk(ownerId: number): void {
  const t = afkTimers.get(ownerId);
  if (t) { clearTimeout(t); afkTimers.delete(ownerId); }
}

async function handleAfkTimeout(ownerId: number): Promise<void> {
  afkTimers.delete(ownerId);
  const { run, meta } = getActiveRun(ownerId);
  if (!run || run.isDead || run.isWon) return;

  // Mark run dead and wipe run gold (they earn nothing from the abandoned run)
  run.gold = 0;
  run.isDead = true;

  // Deduct 5% of total account gold as penalty
  const s = await getOrCreateSession(ownerId);
  const penaltyAmount = Math.max(1, Math.floor(s.user.totalGold * 0.05));
  const actualPenalty = await deductTotalGold(ownerId, penaltyAmount);

  // Clean up group pinned message
  if (meta?.chatId && meta.groupMessageId) {
    groupMessageOwner.delete(meta.groupMessageId);
    try { await bot.telegram.unpinChatMessage(meta.chatId, meta.groupMessageId); } catch {}
    try { await bot.telegram.deleteMessage(meta.chatId, meta.groupMessageId); } catch {}
  }

  // Send darkness message
  const chatId = meta?.chatId ?? ownerId;
  const lang = await getUserLang(ownerId);
  const T = makeTranslator(lang);
  try {
    await bot.telegram.sendMessage(chatId, T("group.afkDeath", { name: s.user.name, penalty: actualPenalty }), { parse_mode: "Markdown" });
  } catch {}
}

// ─────────────────────────────────────────────────────────────────────────────

const cardActionCodes: Record<string, CardAction> = {
  wu:    "weapon_use",
  eq:    "equip",
  sell:  "sell",
  store: "store",
  atk:   "monster_attack",
  tank:  "monster_tank",
  puse:  "potion_use",
  take:  "gold_take",
  ign:   "gold_ignore",
  trig:  "trap_trigger",
  rtake: "relic_take"
};

const cardActionCodeByAction: Record<CardAction, string> = Object.fromEntries(
  Object.entries(cardActionCodes).map(([code, action]) => [action, code])
) as Record<CardAction, string>;

const inventoryActionCodes: Record<string, InventoryAction> = {
  wu: "weapon_use",
  eq: "equip",
  sell: "sell",
  puse: "potion_use",
  take: "gold_take"
};

const inventoryActionCodeByAction: Record<InventoryAction, string> = Object.fromEntries(
  Object.entries(inventoryActionCodes).map(([code, action]) => [action, code])
) as Record<InventoryAction, string>;

async function tr(ctx: AnyCtx) {
  const userId = ctx.from?.id;
  const s = userId ? await getOrCreateSession(userId, ctx.from) : null;
  const lang = s?.user.lang ?? "uk";
  return makeTranslator(lang);
}

function isGroupChat(ctx: AnyCtx): boolean {
  const t = ctx.chat?.type;
  return t === "group" || t === "supergroup";
}

function formatCooldown(ms: number): string {
  const totalMinutes = Math.max(0, Math.floor(ms / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function mdSafe(value: string): string {
  return value.replace(/([_*`[\]])/g, "\\$1");
}

async function buildMainMenu(ctx: AnyCtx) {
  const T = await tr(ctx);
  return Markup.inlineKeyboard([
    [
      Markup.button.callback(T("commands.newGame"), "menu:gameselect"),
      Markup.button.callback(T("shop.open"), "menu:shop")
    ],
    [
      Markup.button.callback(T("commands.profile"), "menu:profile"),
      Markup.button.callback(T("commands.leaders"), "menu:leaders")
    ],
    [
      Markup.button.callback(T("gambling.menuButton"), "menu:gambling"),
      Markup.button.callback(T("accessories.menuButton"), "menu:accessories")
    ]
  ]);
}

async function buildGameSelectKeyboard(ctx: AnyCtx) {
  const T = await tr(ctx);
  return Markup.inlineKeyboard([
    [Markup.button.callback(T("menu.gameSelectNormal"), "menu:classSelect")],
    [Markup.button.callback(T("menu.gameSelectDaily"), "menu:dailyChallenge")],
    [Markup.button.callback(T("menu.gameSelectAbyss"), "menu:abyss")],
    [Markup.button.callback(T("ui.back"), "menu:home")]
  ]);
}

async function buildClassSelectKeyboard(ctx: AnyCtx) {
  const T = await tr(ctx);
  const classes: Array<{ id: CharacterClass | "none"; labelKey: string }> = [
    { id: "warrior",  labelKey: "classes.warrior"  },
    { id: "rogue",    labelKey: "classes.rogue"    },
    { id: "mage",     labelKey: "classes.mage"     },
    { id: "defender", labelKey: "classes.defender" },
    { id: "none",     labelKey: "classes.none"     }
  ];

  const rows = classes.map(({ id, labelKey }) => {
    let emoji = "🎒"; let name: string = id;
    try { emoji = T(`${labelKey}.emoji` as any); } catch {}
    try { name = T(`${labelKey}.name` as any); } catch {}
    return [Markup.button.callback(`${emoji} ${name}`, `class_select:${id}`)];
  });
  rows.push([Markup.button.callback(T("ui.back"), "menu:gameselect")]);
  return Markup.inlineKeyboard(rows);
}

async function showClassSelect(ctx: AnyCtx) {
  const T = await tr(ctx);
  const keyboard = await buildClassSelectKeyboard(ctx);
  const classes: CharacterClass[] = ["warrior", "rogue", "mage", "defender"];
  const lines = [T("classes.title"), T("classes.subtitle"), ""];
  for (const cls of classes) {
    let emoji = "?"; let name: string = cls; let desc = "", note = "";
    try { emoji = T(`classes.${cls}.emoji` as any); } catch {}
    try { name  = T(`classes.${cls}.name` as any);  } catch {}
    try { desc  = T(`classes.${cls}.desc` as any);  } catch {}
    try { note  = T(`classes.${cls}.note` as any);  } catch {}
    lines.push(`${emoji} **${name}** — ${desc}`);
    if (note) lines.push(`_${note}_`);
    lines.push("");
  }
  await editOrReply(ctx, lines.join("\n"), keyboard);
}

async function buildLanguageMenu(ctx: AnyCtx) {
  const T = await tr(ctx);
  return Markup.inlineKeyboard([
    [Markup.button.callback(T("language.ua"), "lang:uk")],
    [Markup.button.callback(T("language.en"), "lang:en")],
    [Markup.button.callback(T("ui.back"), "menu:home")]
  ]);
}

function buildPickRows(run: RunState) {
  if (run.isDead || run.isWon) return [];
  const row = run.visible.map((_, i) => Markup.button.callback(`${i + 1}`, `pick:${i}`));
  return row.length ? [row] : [];
}

function getActiveAbilities(run: RunState): AbilityKey[] {
  return run.abilities.filter(
    (k) => !PASSIVE_ABILITIES.has(k) && !run.usedAbilities.includes(k)
  ) as AbilityKey[];
}

function abilityButtonLabel(T: ReturnType<typeof makeTranslator>, key: string): string {
  try { return T(`shop.abilities.${key}.name`); } catch { return key; }
}

async function buildGameKeyboard(ctx: AnyCtx, run: RunState) {
  const T = await tr(ctx);
  const rows: any[] = [...buildPickRows(run)];
  if (!run.isDead && !run.isWon) {
    const extra: any[] = [];
    if (run.inventory.length > 0) {
      extra.push(Markup.button.callback(T("commands.inventory"), "menu:inventory"));
    }
    if (run.deck.length > 0 && run.visible.length > 0) {
      extra.push(Markup.button.callback(T("buttons.flush"), "flush"));
    }
    if (extra.length > 0) rows.push(extra);

    const activeAbils = getActiveAbilities(run);
    if (activeAbils.length > 0) {
      rows.push(
        activeAbils.map((key) =>
          Markup.button.callback(abilityButtonLabel(T, key), `use_ability:${key}`)
        )
      );
    }

    // Premium row
    const premRow: any[] = [];
    if ((run.hintUsedCount ?? 0) < HINT_LIMIT) {
      premRow.push(Markup.button.callback(
        `💡 ${T("premium.hint")} (${HINT_COST}⭐)`,
        "premium:hint"
      ));
    }
    if (!(run.autoPlayUsed ?? false) && !run.isDaily) {
      const apCost = run.isDaily ? AUTOPLAY_COST_DAILY : AUTOPLAY_COST_NORMAL;
      premRow.push(Markup.button.callback(
        `🤖 ${T("premium.autoplay")} (${apCost}⭐)`,
        "premium:autoplay"
      ));
    }
    if (premRow.length > 0) rows.push(premRow);
  }
  rows.push([Markup.button.callback(T("commands.menu"), "menu:home")]);
  return Markup.inlineKeyboard(rows);
}

function labelForCardAction(T: ReturnType<typeof makeTranslator>, action: CardAction): string {
  switch (action) {
    case "weapon_use":    return T("buttons.use");
    case "equip":         return T("buttons.equip");
    case "sell":          return T("buttons.sell");
    case "store":         return T("buttons.store");
    case "monster_attack":return T("buttons.attack");
    case "monster_tank":  return T("buttons.tank");
    case "potion_use":    return T("buttons.potionUse");
    case "gold_take":     return T("buttons.take");
    case "gold_ignore":   return T("buttons.ignore");
    case "trap_trigger":  return T("buttons.trapTrigger");
    case "relic_take":    return T("buttons.relicTake");
  }
}

function labelForInventoryAction(T: ReturnType<typeof makeTranslator>, action: InventoryAction): string {
  switch (action) {
    case "weapon_use":
      return T("buttons.use");
    case "equip":
      return T("buttons.equip");
    case "sell":
      return T("buttons.sell");
    case "potion_use":
      return T("buttons.potionUse");
    case "gold_take":
      return T("buttons.take");
  }
}

function slotCode(slot: EquipmentSlotKey): string {
  return slot === "weapon" ? "w" : "s";
}

function slotFromCode(code: string): EquipmentSlotKey | undefined {
  if (code === "w") return "weapon";
  if (code === "s") return "shield";
  return undefined;
}

function needsSacrificeForCardEquip(run: RunState, cardIndex: number): EquipmentSlotKey | undefined {
  const card = getVisibleCard(run, cardIndex);
  if (card?.type === "weapon" && run.weaponSlot) return "weapon";
  if (card?.type === "shield" && run.shieldSlot) return "shield";
  return undefined;
}

function needsSacrificeForInventoryEquip(run: RunState, inventoryIndex: number): EquipmentSlotKey | undefined {
  const item = run.inventory[inventoryIndex];
  if (item?.kind === "weapon" && run.weaponSlot) return "weapon";
  if (item?.kind === "shield" && run.shieldSlot) return "shield";
  return undefined;
}

function hasFreeHand(run: RunState): boolean {
  return !run.weaponSlot || !run.shieldSlot;
}

async function editOrReply(ctx: AnyCtx, text: string, keyboard?: any) {
  const opts: any = { parse_mode: "Markdown" };
  if (keyboard) opts.reply_markup = keyboard.reply_markup;

  if (ctx.updateType === "callback_query") {
    try {
      await ctx.editMessageText(text, opts);
      return;
    } catch {
      // Fall back to a new message when Telegram refuses to edit an old one.
    }
  }
  await ctx.reply(text, opts);
}

async function showHome(ctx: AnyCtx, extra?: string) {
  const userId = ctx.from?.id;
  const T = await tr(ctx);
  const lines: string[] = [T("menu.title"), ""];

  if (userId) {
    const result = await claimWeeklyReward(userId, ctx.from);
    const DAY_ICONS = [1, 2, 3, 4, 5, 6, 7].map((d) => (result.claimedDays.includes(d) ? "✅" : "🎁"));
    const strip = DAY_ICONS.join(" · ");
    const rewardSep = "━━━━━━━━━━━━";
    lines.push(T("menu.rewardHeader"));
    lines.push(rewardSep);
    lines.push("");
    lines.push(strip);
    lines.push(T("menu.rewardDays"));
    lines.push("");
    lines.push(rewardSep);
    lines.push("");
    if (result.claimed && result.reward) {
      if (result.reward.type === "gold") {
        lines.push(T("menu.rewardClaimedGold", { n: result.reward.amount }));
      } else {
        let name = result.reward.key;
        try { name = T(`shop.abilities.${result.reward.key}.name`); } catch {}
        lines.push(T("menu.rewardClaimedAbility", { name }));
      }
    } else {
      lines.push(T("menu.rewardWaiting"));
    }
    lines.push(T("menu.nextReward", { time: formatCooldown(result.msUntilNext) }));
  }

  lines.push("", T("start.controls"));
  if (extra) lines.push("", extra);

  await editOrReply(ctx, lines.join("\n"), await buildMainMenu(ctx));
}

async function trackFinishedRun(ctx: AnyCtx, run: RunState): Promise<number> {
  if ((run as any).__finishedTracked) return (run as any).__finishedEarned ?? 0;
  if (!(run.isDead || run.isWon)) return 0;
  (run as any).__finishedTracked = true;

  const userId = ctx.from?.id;
  if (userId) cancelAfk(userId);
  if (!userId) return 0;
  const T = await tr(ctx);
  const s = await getOrCreateSession(userId, ctx.from);
  const meta = getActiveRun(userId).meta;
  // Clean up pinned group message ownership when run ends
  if (meta?.groupMessageId) groupMessageOwner.delete(meta.groupMessageId);
  const chatId = meta?.chatId ?? s.user.lastGroupId;
  const chatTitle = chatId ? "Chat" : undefined;

  const { earned, newAchievements } = await onRunFinished({
    runId: run.runId,
    userId,
    userName: s.user.name,
    gold: run.gold,
    hp: run.hp,
    survived: run.isWon && !run.isDead,
    turns: run.depth,
    chatId,
    chatTitle,
    isDaily: !!meta?.isDaily,
    scenario: meta?.dailyScenario,
    duelId: meta?.duelId,
    hasInsurance: run.abilities.includes("insurance"),
    runStats: run.runStats,
    characterClass: run.characterClass,
    survivorCharmUsed: run.buffs?.survivorUsed,
    abyssCycles: run.abyssCycle,
    endInventoryCount: run.inventory.length,
    relicsCount: run.buffs?.relics?.length ?? 0,
    isAbyss: meta?.isAbyss
  });

  (run as any).__finishedEarned = earned;

  // Achievement unlock notifications (sent to DM so they don't spam groups)
  if (newAchievements.length > 0) {
    const TNotif = await tr(ctx);
    for (const ach of newAchievements) {
      let label = ach;
      try { label = TNotif(`achievements.${ach}` as any); } catch {}
      try {
        await bot.telegram.sendMessage(
          userId,
          `🏅 *${TNotif("achievements.unlockedTitle" as any)}*\n${label}`,
          { parse_mode: "Markdown" }
        );
      } catch {}
    }
  }

  if (chatId) {
    const resultLine = T("group.resultLine", { name: s.user.name, gold: run.gold });
    const status = run.isWon ? T("group.cleared", { name: s.user.name }) : T("group.died", { name: s.user.name });
    await bot.telegram.sendMessage(chatId, `${T("group.resultTitle")}\n\n${status}\n${resultLine}`, { parse_mode: "Markdown" });
  }

  return earned;
}

async function buildPostGameKeyboard(ctx: AnyCtx, isAbyss?: boolean) {
  const T = await tr(ctx);
  return Markup.inlineKeyboard([
    [
      isAbyss
        ? Markup.button.callback(T("postGame.abyssRetry"), "menu:abyss")
        : Markup.button.callback(T("postGame.retry"), "menu:new")
    ],
    [
      Markup.button.callback(T("commands.profile"), "menu:profile"),
      Markup.button.callback(T("commands.menu"), "menu:home")
    ]
  ]);
}

async function showPostGame(ctx: AnyCtx, run: RunState, feedback?: string) {
  const userId = ctx.from?.id;
  if (!userId) return;
  const T = await tr(ctx);
  const earned = await trackFinishedRun(ctx, run);

  const survived = run.isWon && !run.isDead;
  const score = dailyScore(run.gold, run.hp);
  const cycles = run.abyssCycle ?? 1;

  let title: string;
  if (run.isAbyss) title = T("postGame.abyssEnd");
  else if (survived) title = T("postGame.win");
  else title = T("postGame.lose");

  const lines: string[] = [title, ""];

  if (run.isAbyss) {
    lines.push(T("postGame.goldLost", { total: run.gold, earned }));
    lines.push(T("postGame.hpLine", { hp: run.hp }));
    lines.push(T("postGame.abyssScore", { cycles, score }));
  } else if (survived) {
    lines.push(T("postGame.goldKept", { earned, total: run.gold }));
    lines.push(T("postGame.hpLine", { hp: run.hp }));
    lines.push(T("postGame.scoreLine", { score }));
  } else {
    lines.push(T("postGame.goldLost", { total: run.gold, earned }));
    lines.push(T("postGame.hpLine", { hp: run.hp }));
    lines.push(T("postGame.scoreLine", { score }));
  }

  if (run.isDaily && run.dailyScenario) {
    lines.push("", `${T("screen.scenarioLabel")}: _${T(`scenarios.${run.dailyScenario}`)}_`);
    lines.push(T("daily.resultTitle"));
  }

  if (feedback) lines.push("", feedback);
  lines.push("", T("screen.afterGamePrompt"));
  await editOrReply(ctx, lines.join("\n"), await buildPostGameKeyboard(ctx, run.isAbyss));
}

/** Build group-run opts: calculate live bonus % and chatId. */
async function groupRunOpts(ctx: AnyCtx, userId: number): Promise<{ chatId: number; groupBonusPct: number } | undefined> {
  if (!isGroupChat(ctx)) return undefined;
  const chatId = ctx.chat?.id;
  if (!chatId) return undefined;
  const bonus = await calculateGroupBonus(userId, chatId);
  return { chatId, groupBonusPct: Math.round(bonus * 100) };
}

async function showGameState(ctx: AnyCtx, extra?: string) {
  const userId = ctx.from?.id;
  if (!userId) return;

  await getOrCreateSession(userId, ctx.from);
  const { run, meta } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) {
    await showHome(ctx, T("ui.noRun"));
    return;
  }

  if (run.isDead || run.isWon) {
    cancelAfk(userId);
    await showPostGame(ctx, run, extra);
    return;
  }

  // Reset AFK timer on every active-game render
  scheduleAfk(meta?.ownerId ?? userId);

  const renderOpts = meta?.groupBonusPct ? { groupBonusPct: meta.groupBonusPct } : undefined;
  const base = renderStateTextI18n(run, T, renderOpts);
  const msg = extra ? `\n\n${extra}` : "";
  const keyboard = await buildGameKeyboard(ctx, run);

  // ── Group chat: pin once per round, edit within the same round ───────────
  if (isGroupChat(ctx) && meta?.chatId) {
    const ownerId = meta.ownerId ?? userId;
    const isNewRound = run.round !== meta.groupRoundNum;

    const sendAndPin = async () => {
      const sent = await bot.telegram.sendMessage(meta!.chatId!, `${base}${msg}`, {
        parse_mode: "Markdown",
        reply_markup: keyboard.reply_markup
      });
      try { await bot.telegram.pinChatMessage(meta!.chatId!, sent.message_id, { disable_notification: true }); } catch {}
      groupMessageOwner.set(sent.message_id, ownerId);
      setGroupMessageId(userId, sent.message_id);
      setGroupRoundNum(userId, run.round);
    };

    if (!meta.groupMessageId || isNewRound) {
      // New round (or first message): delete old pinned message, send + pin new one
      if (meta.groupMessageId) {
        groupMessageOwner.delete(meta.groupMessageId);
        try { await bot.telegram.unpinChatMessage(meta.chatId, meta.groupMessageId); } catch {}
        try { await bot.telegram.deleteMessage(meta.chatId, meta.groupMessageId); } catch {}
      }
      await sendAndPin();
    } else {
      // Same round: silently edit the existing pinned message
      try {
        await bot.telegram.editMessageText(meta.chatId, meta.groupMessageId, undefined, `${base}${msg}`, {
          parse_mode: "Markdown",
          reply_markup: keyboard.reply_markup
        });
      } catch {
        // Edit failed (message deleted/too old) — fall back to send + pin
        groupMessageOwner.delete(meta.groupMessageId);
        await sendAndPin();
      }
    }

    if (ctx.updateType === "callback_query") {
      try { await ctx.answerCbQuery(); } catch {}
    }
    return;
  }

  await editOrReply(ctx, `${base}${msg}`, keyboard);
}

async function showCardActionMenu(ctx: AnyCtx, cardIndex: number) {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { run } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) return showHome(ctx);

  const card = getVisibleCard(run, cardIndex);
  const actions = getCardActions(run, cardIndex);
  if (!card || actions.length === 0) {
    await ctx.answerCbQuery(T("ui.invalid"));
    await showGameState(ctx);
    return;
  }

  const rows = actions.map((action) => [
    Markup.button.callback(labelForCardAction(T, action), `ca:${cardIndex}:${cardActionCodeByAction[action]}`)
  ]);
  rows.push([Markup.button.callback(T("ui.back"), "menu:state")]);

  await ctx.answerCbQuery(T("ui.ok"));
  const text = `${renderStateTextI18n(run, T)}\n\n${T("actions.chooseCardAction", { card: `${cardIndex + 1}. ${cardDisplayLine(card, T)}` })}`;
  await editOrReply(ctx, text, Markup.inlineKeyboard(rows));
}

async function showMonsterTargetMenu(ctx: AnyCtx, source: "card" | "inventory", sourceIndex: number) {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { run } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) return showHome(ctx);

  const monsters = monsterIndexes(run);
  if (monsters.length === 0) {
    await ctx.answerCbQuery(T("ui.invalid"));
    await showGameState(ctx);
    return;
  }

  const prefix = source === "card" ? "ct" : "it";
  const rows = monsters.map((idx) => [
    Markup.button.callback(T("buttons.target", { n: idx + 1 }), `${prefix}:${sourceIndex}:${idx}`)
  ]);
  rows.push([Markup.button.callback(T("ui.back"), source === "card" ? `pick:${sourceIndex}` : `invsel:${sourceIndex}`)]);

  await ctx.answerCbQuery(T("ui.ok"));
  await editOrReply(ctx, `${renderStateTextI18n(run, T)}\n\n${T("actions.chooseMonsterTarget")}`, Markup.inlineKeyboard(rows));
}

async function showReplaceMenu(ctx: AnyCtx, cardIndex: number) {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { run } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) return showHome(ctx);

  const rows = run.inventory.map((item, idx) => [
    Markup.button.callback(`${T("buttons.replace", { n: idx + 1 })}: ${shortInventoryItem(item)}`, `rep:${cardIndex}:${idx}`)
  ]);
  rows.push([Markup.button.callback(T("ui.back"), `pick:${cardIndex}`)]);
  await editOrReply(ctx, `${renderStateTextI18n(run, T)}\n\n${T("actions.chooseReplace")}`, Markup.inlineKeyboard(rows));
}

async function showSacrificeMenu(
  ctx: AnyCtx,
  source: "card" | "inventory",
  mode: "equip" | "gold" | "potion",
  sourceIndex: number,
  slots: EquipmentSlotKey[]
) {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { run } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) return showHome(ctx);

  const sourceCode = source === "card" ? "c" : "i";
  const modeCode = mode === "equip" ? "eq" : mode;
  const rows = slots.map((slot) => {
    const label = slot === "weapon" ? T("buttons.sacrificeWeapon") : T("buttons.sacrificeShield");
    return [Markup.button.callback(label, `sac:${sourceCode}:${modeCode}:${sourceIndex}:${slotCode(slot)}`)];
  });
  rows.push([Markup.button.callback(T("ui.back"), source === "card" ? `pick:${sourceIndex}` : `invsel:${sourceIndex}`)]);
  await editOrReply(ctx, `${renderStateTextI18n(run, T)}\n\n${T("actions.chooseSacrifice")}`, Markup.inlineKeyboard(rows));
}

async function showInventoryMenu(ctx: AnyCtx) {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { run } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) return showHome(ctx);
  if (run.inventory.length === 0) return editOrReply(ctx, T("ui.inventoryEmpty"), await buildGameKeyboard(ctx, run));

  const rows = run.inventory.map((item, idx) => [
    Markup.button.callback(`${idx + 1}. ${itemDisplayLine(item, T)}`, `invsel:${idx}`)
  ]);
  rows.push([Markup.button.callback(T("ui.back"), "menu:state")]);
  await editOrReply(ctx, `${renderStateTextI18n(run, T)}\n\n${T("actions.showInventory")}`, Markup.inlineKeyboard(rows));
}

async function showInventoryActionMenu(ctx: AnyCtx, inventoryIndex: number) {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { run } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) return showHome(ctx);

  const item = run.inventory[inventoryIndex];
  const actions = getInventoryActions(run, inventoryIndex);
  if (!item || actions.length === 0) {
    await ctx.answerCbQuery(T("ui.invalid"));
    await showGameState(ctx);
    return;
  }

  const rows = actions.map((action) => [
    Markup.button.callback(labelForInventoryAction(T, action), `ia:${inventoryIndex}:${inventoryActionCodeByAction[action]}`)
  ]);
  rows.push([Markup.button.callback(T("ui.back"), "menu:inventory")]);

  await ctx.answerCbQuery(T("ui.ok"));
  await editOrReply(
    ctx,
    `${renderStateTextI18n(run, T)}\n\n${T("actions.chooseInventoryAction", { item: `${inventoryIndex + 1}. ${itemDisplayLine(item, T)}` })}`,
    Markup.inlineKeyboard(rows)
  );
}

async function showDailyLeaderboard(ctx: AnyCtx) {
  const T = await tr(ctx);
  const daily = await getDailyLeaderboard(10);
  const ids = daily.list.map((x) => x.userId);
  const names = await getUserNameMap(ids);
  const body =
    daily.list.length === 0
      ? T("daily.empty")
      : daily.list
          .map((x, i) => T("daily.line", { n: i + 1, name: names.get(x.userId) ?? String(x.userId), score: x.score }))
          .join("\n");
  await editOrReply(ctx, `${T("daily.title")}\n\n${body}`, await buildMainMenu(ctx));
}

function getProfileRank(T: ReturnType<typeof makeTranslator>, bestRun: number): string {
  let key: string;
  if (bestRun < 30)  key = "profile.ranks.novice";
  else if (bestRun < 60)  key = "profile.ranks.seeker";
  else if (bestRun < 100) key = "profile.ranks.survivor";
  else if (bestRun < 150) key = "profile.ranks.hunter";
  else if (bestRun < 200) key = "profile.ranks.hero";
  else key = "profile.ranks.legend";
  try { return T(key); } catch { return key; }
}

function getProfilePlaystyle(
  T: ReturnType<typeof makeTranslator>,
  ps: { damageTakenTotal: number; damageDealtTotal: number; goldEarnedFromSelling: number },
  totalGold: number
): string {
  let key: string;
  if (ps.damageTakenTotal > ps.damageDealtTotal * 1.2)      key = "profile.playstyles.tank";
  else if (ps.damageDealtTotal > ps.damageTakenTotal * 1.2) key = "profile.playstyles.damager";
  else if (ps.goldEarnedFromSelling > totalGold * 0.4)      key = "profile.playstyles.economist";
  else                                                       key = "profile.playstyles.balanced";
  try { return T(key); } catch { return key; }
}

async function showMyProfile(ctx: AnyCtx) {
  const userId = ctx.from?.id;
  if (!userId) return;
  const s = await getOrCreateSession(userId, ctx.from);
  const T = await tr(ctx);
  const runsFile = await loadRuns();
  const runs = Array.isArray(runsFile.runs) ? runsFile.runs.filter((r) => r.userId === userId) : [];
  const totalRuns = Math.max(s.user.runs, runs.length);
  const clears = runs.filter((r) => r.survived).length;
  const defeats = Math.max(0, totalRuns - clears);
  const winRate = totalRuns > 0 ? ((clears / totalRuns) * 100).toFixed(1) : "0.0";
  const dailyRuns = runs.filter((r) => r.isDaily).length;
  const bestRun = s.user.bestRun ?? 0;

  const rank = getProfileRank(T, bestRun);
  const ps = s.user.playerStats ?? { damageTakenTotal: 0, damageDealtTotal: 0, goldEarnedFromSelling: 0 };
  const playstyle = getProfilePlaystyle(T, ps, s.user.totalGold);

  const lastWinLine = s.user.lastDailyWinDate
    ? T("profile.lastWin", { date: s.user.lastDailyWinDate })
    : T("profile.noWins");

  const achievements = s.user.achievements ?? [];
  const achievementLines = achievements.length === 0
    ? T("profile.achievementLocked")
    : achievements.map((k) => {
        let label: string;
        try { label = T(`achievements.${k}`); } catch { label = k; }
        return `🔓 ${label}`;
      }).join("\n");

  const dash = "━━━━━━━━━━━━━━━━";
  const dashLong = "━━━━━━━━━━━━━━━━━━━━━━";

  const streak = s.user.streak ?? 0;
  const streakLine = streak > 0
    ? `🔥 ${T("streak.label")}: **${streak}** ${T("streak.days", { n: streak })}`
    : `🔥 ${T("streak.label")}: ${T("streak.none")}`;

  const gs = s.user.gamblingStats;
  const gamblingLine = gs && gs.bets > 0
    ? `🎰 ${T("gambling.statsTitle")}: ${gs.bets} ставок · 💸 ${gs.wagered} · 💰 ${gs.won}`
    : "";

  const text = [
    "╔══════════════════╗",
    `        👤 **${mdSafe(s.user.name)}**`,
    "╚══════════════════╝",
    "",
    `🏆 ${rank}`,
    "",
    `${T("profile.styleLabel")}: ${playstyle}`,
    "",
    `${T("profile.stats")} ${dash}`,
    `├ ⚔️ ${T("profile.runs")}: **${totalRuns}**`,
    `├ 🏆 ${T("profile.wins")}: **${clears}**`,
    `├ 💀 ${T("profile.losses")}: **${defeats}**`,
    `└ 📈 **${winRate}%**`,
    dashLong,
    "",
    `${T("profile.personal")} ${dash}`,
    `├ 💰 **${s.user.totalGold}** ${T("profile.goldLabel")}`,
    `├ 🔥 **${bestRun}** ${T("profile.recordLabel")}`,
    `└ ${streakLine}`,
    dashLong,
    "",
    `📅 ${T("profile.daily")}: **${dailyRuns}**`,
    lastWinLine,
    ...(gamblingLine ? ["", gamblingLine] : []),
    "",
    dash,
    "",
    `🏅 ${T("profile.achievements")}`,
    achievementLines
  ].join("\n");

  await editOrReply(ctx, text, await buildMainMenu(ctx));
}

async function showLeaders(ctx: AnyCtx) {
  const T = await tr(ctx);
  const [usersFile, runsFile] = await Promise.all([loadUsers(), loadRuns()]);
  const runs = Array.isArray(runsFile.runs) ? runsFile.runs : [];
  const rows = (Array.isArray(usersFile.users) ? usersFile.users : [])
    .map((user) => {
      const userRuns = runs.filter((run) => run.userId === user.userId);
      const games = Math.max(Number(user.runs) || 0, userRuns.length);
      const wins = userRuns.filter((run) => run.survived).length;
      const winRate = games > 0 ? Math.round((wins / games) * 100) : 0;
      return { name: String(user.name ?? "???"), totalGold: Number(user.totalGold) || 0, games, winRate };
    })
    .sort((a, b) => b.totalGold - a.totalGold || b.winRate - a.winRate || b.games - a.games)
    .slice(0, 10);

  const body =
    rows.length === 0
      ? T("top.empty")
      : rows
          .map(
            (row, index) =>
              `${index + 1}. ${mdSafe(row.name)}\n🎮 ${row.games} ${T("leaders.games")} | 📈 ${row.winRate}% WR | 💰 ${row.totalGold} ${T("leaders.gold")}`
          )
          .join("\n\n");

  await ctx.reply(`${T("leaders.title")}\n\n${body}`, { parse_mode: "Markdown", reply_markup: (await buildMainMenu(ctx)).reply_markup });
}

const pendingBets = new Map<number, number>();
const DEFAULT_BET = 25;
const MIN_BET_LOCAL = 5;

function getPendingBet(userId: number): number {
  return pendingBets.get(userId) ?? DEFAULT_BET;
}

function setPendingBet(userId: number, value: number, maxAllowed: number): number {
  const clamped = Math.max(MIN_BET_LOCAL, Math.min(Math.floor(value), Math.max(MIN_BET_LOCAL, maxAllowed)));
  pendingBets.set(userId, clamped);
  return clamped;
}

async function showGamblingDen(ctx: AnyCtx, resultLine?: string) {
  const userId = ctx.from?.id;
  if (!userId) return;
  const s = await getOrCreateSession(userId, ctx.from);
  const T = await tr(ctx);
  const gold = s.user.totalGold ?? 0;
  const gs = s.user.gamblingStats;

  // Auto-cap pending bet to current balance
  let bet = getPendingBet(userId);
  if (bet > gold) bet = setPendingBet(userId, gold, gold);
  if (bet < MIN_BET_LOCAL) bet = setPendingBet(userId, MIN_BET_LOCAL, gold);

  const sep = "━━━━━━━━━━━━━━━━";
  const lines: string[] = [
    "╔══════════════════════╗",
    `         ${T("gambling.title")}`,
    "╚══════════════════════╝",
    "",
    T("gambling.balance", { gold }),
    sep,
    T("gambling.oddsLine"),
    T("gambling.odds1"),
    T("gambling.odds2"),
    T("gambling.odds3"),
    sep,
    `🎯 ${T("gambling.currentBet", { bet })}`,
    sep
  ];
  if (gs) {
    lines.push(`📊 ${gs.bets} ставок · 💰 ${gs.won} виграно · 💸 ${gs.wagered} поставлено`);
    lines.push(sep);
  }
  if (resultLine) lines.push("", resultLine);

  const canBet = gold >= MIN_BET_LOCAL;

  const rows: any[] = [
    [
      Markup.button.callback("➖ 100", "gamble:bet:-100"),
      Markup.button.callback("➖ 10",  "gamble:bet:-10"),
      Markup.button.callback("➕ 10",  "gamble:bet:+10"),
      Markup.button.callback("➕ 100", "gamble:bet:+100")
    ],
    [
      Markup.button.callback("➖ 500",  "gamble:bet:-500"),
      Markup.button.callback("♻️ 25",   "gamble:bet:reset"),
      Markup.button.callback("💯 ALL",  "gamble:bet:max"),
      Markup.button.callback("➕ 500",  "gamble:bet:+500")
    ],
    canBet
      ? [Markup.button.callback(T("gambling.rollButton", { bet }), "gamble:roll")]
      : [Markup.button.callback(T("gambling.noFundsBtn"), "gamble:noop")],
    [Markup.button.callback(T("gambling.mysteryBox"), "gamble:box")],
    [Markup.button.callback(T("gambling.back"),       "menu:home")]
  ];

  await editOrReply(ctx, lines.join("\n"), Markup.inlineKeyboard(rows));
}

async function showShop(ctx: AnyCtx) {
  const userId = ctx.from?.id;
  if (!userId) return;
  const s = await getOrCreateSession(userId, ctx.from);
  const T = await tr(ctx);
  const gold = s.user.totalGold ?? 0;
  const purchased = s.user.purchasedAbilities ?? [];
  const equipped = s.user.equippedAbilities ?? [];

  // Equipped ability bar: [👁][💸][⬜]
  const equippedBar = "⚡ " + Array.from({ length: MAX_EQUIPPED }, (_, i) => {
    const key = equipped[i];
    if (!key) return "[🔳]";
    const entry = SHOP_CATALOG.find((a) => a.key === key);
    return `[${entry?.emoji ?? "?"}]`;
  }).join("");

  const sep = "━━━━━━━━━━━━━━━━";
  const lines: string[] = [
    "╔══════════════════════╗",
    `         🏪 **${T("shop.title")}**`,
    "╚══════════════════════╝",
    "",
    `💰 ${T("shop.gold")}: **${gold}**`,
    equippedBar,
    `💡 _${T("shop.equippedHint").replace(/^_|_$/g, "")}_`,
    sep,
    ""
  ];

  const rows: any[] = [];

  for (const ability of SHOP_CATALOG) {
    const isOwned = purchased.includes(ability.key);
    const isEquipped = equipped.includes(ability.key);
    const stateIcon = isEquipped ? "🟢" : isOwned ? "🟡" : "🔒";
    let name: string, effect: string, note: string;
    try { name = T(`shop.abilities.${ability.key}.name`); } catch { name = ability.key; }
    try { effect = T(`shop.abilities.${ability.key}.effect`); } catch { effect = ""; }
    try { note = T(`shop.abilities.${ability.key}.note`); } catch { note = ""; }

    lines.push(`${stateIcon} ${ability.emoji} **${name}**`);
    if (effect) lines.push(`├ ${effect}`);
    if (note)   lines.push(`└ _${note}_`);
    if (!isOwned) lines.push(`💰 ${ability.price}`);
    lines.push("");

    const canAfford = gold >= ability.price;
    if (!isOwned) {
      const btnLabel = canAfford
        ? `💰 ${ability.price}  ${ability.emoji} ${name}`
        : `🔒 ${ability.price} 💰  ${name}`;
      rows.push([Markup.button.callback(btnLabel, `shop_buy:${ability.key}`)]);
    } else {
      const btnLabel = isEquipped
        ? `${T("shop.unequipButton")}  ${ability.emoji} ${name}`
        : `${T("shop.equipButton")}  ${ability.emoji} ${name}`;
      rows.push([Markup.button.callback(btnLabel, `shop_equip:${ability.key}`)]);
    }
  }

  rows.push([Markup.button.callback(T("shop.back"), "menu:home")]);
  await editOrReply(ctx, lines.join("\n"), Markup.inlineKeyboard(rows));
}

let botUsername: string | null = null;
async function getBotUsername(): Promise<string> {
  if (botUsername) return botUsername;
  const me = bot.botInfo ?? (await bot.telegram.getMe());
  botUsername = me.username ?? "";
  return botUsername;
}

async function groupPlayLink(chatId: number, payload: string): Promise<string> {
  const u = await getBotUsername();
  return `https://t.me/${u}?start=${payload}_${chatId}`;
}

// ── Premium: Hint & Auto-play ─────────────────────────────────────────────────

bot.action(/^premium:(hint|autoplay)$/, async (ctx) => {
  await ctx.answerCbQuery();
  const userId = ctx.from?.id;
  if (!userId) return;

  const { run } = getActiveRun(userId);
  const T = await tr(ctx);

  if (!run || run.isDead || run.isWon) {
    await ctx.answerCbQuery(T("ui.runOver"), { show_alert: true });
    return;
  }

  const feature = ctx.match[1] as "hint" | "autoplay";

  // Check per-run limits
  if (feature === "hint" && (run.hintUsedCount ?? 0) >= HINT_LIMIT) {
    await ctx.answerCbQuery(T("premium.hintLimit"), { show_alert: true });
    return;
  }
  if (feature === "autoplay" && (run.autoPlayUsed ?? false)) {
    await ctx.answerCbQuery(T("premium.autoplayLimit"), { show_alert: true });
    return;
  }
  if (feature === "autoplay" && run.isDaily) {
    await ctx.answerCbQuery(T("premium.autoplayDisabledDaily"), { show_alert: true });
    return;
  }

  const cost = feature === "hint" ? HINT_COST : (run.isDaily ? AUTOPLAY_COST_DAILY : AUTOPLAY_COST_NORMAL);
  const have = await getUserStars(userId);

  if (have >= cost) {
    // Execute immediately
    await deductStars(userId, cost);
    if (feature === "hint") {
      await executePremiumHint(ctx, run, T);
    } else {
      await executePremiumAutoPlay(ctx, run, T);
    }
  } else {
    // Trigger Stars purchase flow
    const packSize = calcPackSize(cost, have);
    const chatId = ctx.chat?.id;
    if (!chatId) return;

    await ctx.telegram.sendInvoice(chatId, {
      title:          T("premium.packTitle", { n: packSize }),
      description:    T("premium.packDescription"),
      payload:        `${feature}:${packSize}`,
      provider_token: "",
      currency:       "XTR",
      prices:         [{ label: `${packSize} Stars`, amount: packSize }]
    });
  }
});

async function executePremiumHint(ctx: AnyCtx, run: RunState, T: ReturnType<typeof makeTranslator>) {
  run.hintUsedCount = (run.hintUsedCount ?? 0) + 1;

  const s = await getOrCreateSession(ctx.from!.id, ctx.from);
  const lang = s.user.lang ?? "uk";
  const hint = computeHint(run, lang);
  const remaining = HINT_LIMIT - run.hintUsedCount;

  let text: string;
  if (!hint) {
    text = `${T("premium.hintTitle")}\n\n${T("premium.hintNoMoves")}`;
  } else if (hint.isFlush) {
    text = [
      `${T("premium.hintTitle")}`,
      "",
      `👉 ${T("premium.hintFlush")}`,
      "",
      `_${T("premium.hintRemaining", { n: remaining, max: HINT_LIMIT })}_`
    ].join("\n");
  } else {
    let reasonKey = `premium.reason.${hint.action ?? ""}` as any;
    let reason = "";
    try { reason = T(reasonKey); } catch { reason = ""; }

    text = [
      `${T("premium.hintTitle")}`,
      "",
      `👉 ${T("premium.hintCardPrefix")}: **[${(hint.cardIndex ?? 0) + 1}] ${hint.cardLabel}** — ${hint.actionLabel}`,
      reason ? `\n${T("premium.hintReason")}:\n${reason}` : "",
      "",
      `_${T("premium.hintRemaining", { n: remaining, max: HINT_LIMIT })}_`
    ].filter(Boolean).join("\n");
  }

  await ctx.reply(text, { parse_mode: "Markdown" });
}

async function executePremiumAutoPlay(ctx: AnyCtx, run: RunState, T: ReturnType<typeof makeTranslator>) {
  run.autoPlayUsed = true;

  const s = await getOrCreateSession(ctx.from!.id, ctx.from);
  const lang = s.user.lang ?? "uk";
  const result = runAutoPlay(run, lang);  // mutates run in-place

  const stepLines = result.steps.slice(0, 25).map((l) => `▶️ ${l}`).join("\n");
  const more = result.steps.length > 25 ? `\n… (+${result.steps.length - 25})` : "";

  const text = [
    `${T("premium.autoplayTitle")}`,
    "",
    stepLines || T("premium.autoplayNoMoves"),
    more,
    "",
    `🏁 ${T("premium.autoplayResult")}:`,
    `❤️ ${result.finalHp} HP   💰 ${result.finalGold} ${T("game.gold")}`
  ].join("\n");

  await ctx.reply(text, { parse_mode: "Markdown" });

  // Show updated game state (post-game screen if finished)
  await showGameState(ctx);
}

// ── Telegram Stars: pre-checkout + payment ────────────────────────────────────

bot.on("pre_checkout_query", async (ctx) => {
  await ctx.telegram.answerPreCheckoutQuery((ctx as any).preCheckoutQuery.id, true);
});

bot.on("message", async (ctx, next) => {
  const payment = (ctx.message as any)?.successful_payment;
  if (!payment) return next();

  const userId = ctx.from?.id;
  if (!userId) return;

  // Payload format: "hint:10" | "autoplay:15"
  const [feature, amountStr] = String(payment.invoice_payload).split(":");
  const amount = parseInt(amountStr ?? "0", 10);
  if (!feature || isNaN(amount) || amount <= 0) return;

  const newBalance = await addStars(userId, amount);
  const T = await tr(ctx);
  const s = await getOrCreateSession(userId, ctx.from);

  void logStarsPurchase({
    userId,
    userName: s.user.name,
    amount,
    feature,
    chargeId: payment.telegram_payment_charge_id ?? "unknown"
  });

  await ctx.reply(`✨ +${amount}⭐ ${T("premium.starsReceived")} ${T("premium.starsBalance", { n: newBalance })}`,
    { parse_mode: "Markdown" }
  );

  // Auto-execute the feature that triggered the purchase
  const { run } = getActiveRun(userId);
  if (!run || run.isDead || run.isWon) return;

  const cost = feature === "hint" ? HINT_COST : (run.isDaily ? AUTOPLAY_COST_DAILY : AUTOPLAY_COST_NORMAL);
  const deducted = await deductStars(userId, cost);
  if (!deducted) return;

  if (feature === "hint" && (run.hintUsedCount ?? 0) < HINT_LIMIT) {
    await executePremiumHint(ctx, run, T);
  } else if (feature === "autoplay" && !(run.autoPlayUsed ?? false) && !run.isDaily) {
    await executePremiumAutoPlay(ctx, run, T);
  }
});

// ─────────────────────────────────────────────────────────────────────────────

bot.start(async (ctx) => {
  const userId = ctx.from?.id;
  const text: string = ctx.message?.text ?? "";
  const payload = text.split(" ").slice(1).join(" ").trim();
  if (payload && userId) {
    const parts = payload.split("_");
    if (parts[0] === "play" && parts[1]) {
      const chatId = Number(parts[1]);
      if (!Number.isNaN(chatId)) await setLastGroupId(userId, chatId, ctx.from);
    }
    if (parts[0] === "daily" && parts[1]) {
      const chatId = Number(parts[1]);
      if (!Number.isNaN(chatId)) await setLastGroupId(userId, chatId, ctx.from);
      const daily = await getOrResetDaily();
      await startNewRun(userId, { seed: daily.seed, chatId, isDaily: true, dailyScenario: daily.scenario }, ctx.from);
      const T = await tr(ctx);
      await showGameState(ctx, T("daily.started"));
      return;
    }
    if (parts[0] === "duel" && parts[1]) {
      const duelId = parts[1];
      const chatId = parts[2] ? Number(parts[2]) : undefined;
      if (chatId && !Number.isNaN(chatId)) await setLastGroupId(userId, chatId, ctx.from);
      const duel = await getDuel(duelId);
      if (duel) {
        await startNewRun(userId, { seed: duel.seed, chatId, duelId }, ctx.from);
        const T = await tr(ctx);
        await showGameState(ctx, T("duel.startHint"));
        return;
      }
    }
  }

  await showHome(ctx);
});

bot.command("help", async (ctx) => {
  const T = await tr(ctx);
  const sep = "━━━━━━━━━━━━━━━━";
  const text = [
    T("help.title"),
    sep,
    T("help.basics"),
    T("help.goal"),
    "",
    T("help.cards"),
    "",
    T("help.mechanics"),
    sep,
    T("help.inventory"),
    T("help.flush"),
    sep,
    T("help.tip")
  ].join("\n");
  await editOrReply(ctx, text, await buildMainMenu(ctx));
});

bot.command("top", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const T = await tr(ctx);
  const chat = ctx.chat;
  if (chat?.type === "group" || chat?.type === "supergroup") {
    const chatId = chat.id;
    const title = "title" in chat ? (chat.title ?? "Chat") : "Chat";
    const { list } = await getChatLeaderboard(chatId, title, "allTime");
    const ids = list.map((x) => x.userId);
    const names = await getUserNameMap(ids);
    const body =
      list.length === 0
        ? T("top.empty")
        : list.map((x, i) => T("top.line", { n: i + 1, name: names.get(x.userId) ?? String(x.userId), score: x.score })).join("\n");
    await editOrReply(ctx, `${T("top.chat")}\n\n${body}`, await buildMainMenu(ctx));
    return;
  }

  const s = await getOrCreateSession(userId, ctx.from);
  const u = s.user;
  const text =
    `${T("top.me")}\n\n` +
    `👤 ${u.name}\n` +
    `💰 ${T("game.gold")}: **${u.totalGold}**\n` +
    `🎮 Runs: **${u.runs}**\n` +
    `🏅 Best: **${u.bestRun}**`;
  await editOrReply(ctx, text, await buildMainMenu(ctx));
});

bot.command("leaders", async (ctx) => {
  await showLeaders(ctx);
});

bot.command("myprofile", async (ctx) => {
  await showMyProfile(ctx);
});

bot.command("profile", async (ctx) => {
  await showMyProfile(ctx);
});

bot.command("daily", async (ctx) => {
  await showDailyLeaderboard(ctx);
});

bot.command("dailychallenge", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const T = await tr(ctx);
  const daily = await getOrResetDaily();
  await startNewRun(userId, { seed: daily.seed, isDaily: true, dailyScenario: daily.scenario }, ctx.from);
  await showGameState(ctx, T("daily.started"));
});

bot.command("duel", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const T = await tr(ctx);
  const replyTo = (ctx.message as any)?.reply_to_message;
  const opponentId = replyTo?.from?.id;
  if (!opponentId) {
    await editOrReply(ctx, `${T("duel.challenge")}`.replace("{p1}", "You").replace("{p2}", "@user"), await buildMainMenu(ctx));
    return;
  }
  const duel = await createDuel({ chatId: isGroupChat(ctx) ? ctx.chat.id : undefined, player1: userId, player2: opponentId });
  const kb = Markup.inlineKeyboard([
    [
      Markup.button.callback(T("duel.accept"), `duel_accept:${duel.duelId}`),
      Markup.button.callback(T("duel.decline"), `duel_decline:${duel.duelId}`)
    ]
  ]);
  const s1 = await getOrCreateSession(userId, ctx.from);
  const p2name = replyTo?.from?.first_name ?? "Player";
  await editOrReply(ctx, T("duel.challenge", { p1: s1.user.name, p2: p2name }), kb);
});

bot.command("lang", async (ctx) => {
  await editOrReply(ctx, `${(await tr(ctx))("language.title")}`, await buildLanguageMenu(ctx));
});

bot.command("eng", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  await setUserLang(userId, "en", ctx.from);
  const T = await tr(ctx);
  await editOrReply(ctx, `${T("language.changedToEn")}\n\n${T("start.controls")}`, await buildMainMenu(ctx));
});

async function switchToUk(ctx: AnyCtx) {
  const userId = ctx.from?.id;
  if (!userId) return;
  await setUserLang(userId, "uk", ctx.from);
  const T = await tr(ctx);
  await editOrReply(ctx, `${T("language.changedToUk")}\n\n${T("start.controls")}`, await buildMainMenu(ctx));
}

bot.command("uk", switchToUk);
bot.command("ua", switchToUk);
bot.command("ukr", switchToUk);

bot.command("new", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  await startNewRun(userId, undefined, ctx.from);
  await showGameState(ctx, (await tr(ctx))("actions.newRun"));
});

bot.command("state", async (ctx) => {
  await showGameState(ctx);
});

bot.command("abilities", async (ctx) => {
  const T = await tr(ctx);
  const list = abilitiesCatalog()
    .map((a) => `- **${a.name}** (\`${a.key}\`): ${a.desc}`)
    .join("\n");
  await editOrReply(ctx, `${T("abilities.title")}\n${list}\n\n${T("abilities.note")}`, await buildMainMenu(ctx));
});

bot.command("sell", async (ctx) => {
  await showInventoryMenu(ctx);
});

bot.command("drink", async (ctx) => {
  await showInventoryMenu(ctx);
});

async function announceGroupEntry(ctx: AnyCtx, name: string, mode: string): Promise<void> {
  if (!isGroupChat(ctx)) return;
  const chatId = ctx.chat?.id;
  if (!chatId) return;
  try {
    await bot.telegram.sendMessage(chatId,
      `⚔️ **${mdSafe(name)}** зайшов у підземелля! _(${mode})_\n🚫 Кнопки — тільки для нього.`,
      { parse_mode: "Markdown" }
    );
  } catch {}
}

bot.action("menu:classSelect", async (ctx) => {
  await ctx.answerCbQuery((await tr(ctx))("ui.ok"));
  await showClassSelect(ctx);
});

bot.action(/class_select:(.+)/, async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const T = await tr(ctx);
  const raw = String(ctx.match[1]);
  const cls = raw === "none" ? undefined : raw as CharacterClass;
  if (cls) pendingClass.set(userId, cls);
  else pendingClass.delete(userId);

  const s = await getOrCreateSession(userId, ctx.from);
  const grp = await groupRunOpts(ctx, userId);
  await startNewRun(userId, { ...(grp ?? {}), characterClass: cls }, ctx.from);
  await ctx.answerCbQuery(T("ui.ok"));
  const className = cls ? (() => { try { return T(`classes.${cls}.name` as any); } catch { return cls; } })() : "";
  const modeLabel = cls ? `⚔️ ${className}` : "⚔️ Звичайна";
  await announceGroupEntry(ctx, s.user.name, modeLabel);
  await showGameState(ctx, T("actions.newRun"));
});

bot.action("menu:new", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const T = await tr(ctx);
  const s = await getOrCreateSession(userId, ctx.from);
  const grp = await groupRunOpts(ctx, userId);
  // Start with no class (direct /new command = quick start)
  await startNewRun(userId, grp ? { chatId: grp.chatId, groupBonusPct: grp.groupBonusPct } : undefined, ctx.from);
  await ctx.answerCbQuery(T("ui.ok"));
  await announceGroupEntry(ctx, s.user.name, "⚔️ Звичайна");
  await showGameState(ctx, T("actions.newRun"));
});

bot.action("menu:home", async (ctx) => {
  await ctx.answerCbQuery((await tr(ctx))("ui.ok"));
  await showHome(ctx);
});

bot.action("menu:gameselect", async (ctx) => {
  const T = await tr(ctx);
  await ctx.answerCbQuery(T("ui.ok"));
  await editOrReply(ctx, T("menu.gameSelectTitle"), await buildGameSelectKeyboard(ctx));
});

bot.action("menu:profile", async (ctx) => {
  await ctx.answerCbQuery((await tr(ctx))("ui.ok"));
  await showMyProfile(ctx);
});

bot.action("menu:leaders", async (ctx) => {
  await ctx.answerCbQuery((await tr(ctx))("ui.ok"));
  await showLeaders(ctx);
});

bot.action("menu:dailyChallenge", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const T = await tr(ctx);
  const s = await getOrCreateSession(userId, ctx.from);
  const daily = await getOrResetDaily();
  const grp = await groupRunOpts(ctx, userId);
  await startNewRun(
    userId,
    { seed: daily.seed, isDaily: true, dailyScenario: daily.scenario, ...(grp ?? {}) },
    ctx.from
  );
  await ctx.answerCbQuery(T("ui.ok"));
  await announceGroupEntry(ctx, s.user.name, "📅 Щоденне");
  await showGameState(ctx, T("daily.started"));
});

bot.action("menu:abyss", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const T = await tr(ctx);
  const s = await getOrCreateSession(userId, ctx.from);
  const grp = await groupRunOpts(ctx, userId);
  await startNewRun(userId, { isAbyss: true, ...(grp ?? {}) }, ctx.from);
  await ctx.answerCbQuery(T("ui.ok"));
  await announceGroupEntry(ctx, s.user.name, "🌀 Безодня");
  await showGameState(ctx, T("abyss.started"));
});

bot.action("menu:state", async (ctx) => {
  await ctx.answerCbQuery((await tr(ctx))("ui.ok"));
  await showGameState(ctx);
});

bot.action("menu:inventory", async (ctx) => {
  await ctx.answerCbQuery((await tr(ctx))("ui.ok"));
  await showInventoryMenu(ctx);
});

bot.action("lang:uk", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  await setUserLang(userId, "uk", ctx.from);
  const T = await tr(ctx);
  await ctx.answerCbQuery(T("ui.ok"));
  await editOrReply(ctx, `${T("language.changedToUk")}\n\n${T("start.controls")}`, await buildMainMenu(ctx));
});

bot.action("lang:en", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  await setUserLang(userId, "en", ctx.from);
  const T = await tr(ctx);
  await ctx.answerCbQuery(T("ui.ok"));
  await editOrReply(ctx, `${T("language.changedToEn")}\n\n${T("start.controls")}`, await buildMainMenu(ctx));
});

bot.action(/pick:(\d+)/, async (ctx) => {
  await showCardActionMenu(ctx, Number(ctx.match[1]));
});

bot.action(/ca:(\d+):(\w+)/, async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { run } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) return showHome(ctx);

  const cardIndex = Number(ctx.match[1]);
  const action = cardActionCodes[String(ctx.match[2])];
  if (!action) {
    await ctx.answerCbQuery(T("ui.invalid"));
    return showGameState(ctx);
  }

  if (action === "weapon_use") {
    await ctx.answerCbQuery(T("ui.invalid"));
    await showGameState(ctx, T("ui.invalid"));
    return;
  }

  if (action === "equip") {
    const sacrificeSlot = needsSacrificeForCardEquip(run, cardIndex);
    if (sacrificeSlot) {
      await ctx.answerCbQuery(T("ui.ok"));
      await showSacrificeMenu(ctx, "card", "equip", cardIndex, [sacrificeSlot]);
      return;
    }
  }

  if (action === "gold_take" && !hasFreeHand(run)) {
    await ctx.answerCbQuery(T("ui.ok"));
    await showSacrificeMenu(ctx, "card", "gold", cardIndex, ["weapon", "shield"]);
    return;
  }

  if (action === "potion_use" && !hasFreeHand(run)) {
    await ctx.answerCbQuery(T("ui.ok"));
    await showSacrificeMenu(ctx, "card", "potion", cardIndex, ["weapon", "shield"]);
    return;
  }

  if (action === "store" && run.inventory.length >= run.inventoryLimit) {
    await ctx.answerCbQuery(T("ui.ok"));
    await showReplaceMenu(ctx, cardIndex);
    return;
  }

  const msg = resolveCardAction(run, cardIndex, action);
  await ctx.answerCbQuery(T("ui.ok"));
  await showGameState(ctx, renderActionFeedbackI18n(msg, T));
});

bot.action(/ct:(\d+):(\d+)/, async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { run } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) return showHome(ctx);
  const msg = resolveCardAction(run, Number(ctx.match[1]), "weapon_use", Number(ctx.match[2]));
  await ctx.answerCbQuery(T("ui.ok"));
  await showGameState(ctx, renderActionFeedbackI18n(msg, T));
});

bot.action(/rep:(\d+):(\d+)/, async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { run } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) return showHome(ctx);
  const msg = replaceInventoryWithVisibleCard(run, Number(ctx.match[1]), Number(ctx.match[2]));
  await ctx.answerCbQuery(T("ui.ok"));
  await showGameState(ctx, renderActionFeedbackI18n(msg, T));
});

bot.action(/invsel:(\d+)/, async (ctx) => {
  await showInventoryActionMenu(ctx, Number(ctx.match[1]));
});

bot.action(/ia:(\d+):(\w+)/, async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { run } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) return showHome(ctx);

  const inventoryIndex = Number(ctx.match[1]);
  const action = inventoryActionCodes[String(ctx.match[2])];
  if (!action) {
    await ctx.answerCbQuery(T("ui.invalid"));
    return showGameState(ctx);
  }

  if (action === "weapon_use") {
    await ctx.answerCbQuery(T("ui.invalid"));
    await showGameState(ctx, T("ui.invalid"));
    return;
  }

  if (action === "equip") {
    const sacrificeSlot = needsSacrificeForInventoryEquip(run, inventoryIndex);
    if (sacrificeSlot) {
      await ctx.answerCbQuery(T("ui.ok"));
      await showSacrificeMenu(ctx, "inventory", "equip", inventoryIndex, [sacrificeSlot]);
      return;
    }
  }

  if ((action === "potion_use" || action === "gold_take") && !hasFreeHand(run)) {
    await ctx.answerCbQuery(T("ui.ok"));
    await showSacrificeMenu(ctx, "inventory", action === "potion_use" ? "potion" : "gold", inventoryIndex, ["weapon", "shield"]);
    return;
  }

  const msg = resolveInventoryAction(run, inventoryIndex, action);
  await ctx.answerCbQuery(T("ui.ok"));
  await showGameState(ctx, renderActionFeedbackI18n(msg, T));
});

bot.action(/it:(\d+):(\d+)/, async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { run } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) return showHome(ctx);
  const msg = resolveInventoryAction(run, Number(ctx.match[1]), "weapon_use", Number(ctx.match[2]));
  await ctx.answerCbQuery(T("ui.ok"));
  await showGameState(ctx, renderActionFeedbackI18n(msg, T));
});

bot.action(/sac:(c|i):(eq|gold|potion):(\d+):(w|s)/, async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { run } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) return showHome(ctx);

  const source = String(ctx.match[1]);
  const mode = String(ctx.match[2]);
  const sourceIndex = Number(ctx.match[3]);
  const slot = slotFromCode(String(ctx.match[4]));
  if (!slot) {
    await ctx.answerCbQuery(T("ui.invalid"));
    return showGameState(ctx);
  }

  const msg =
    source === "c"
      ? resolveCardActionWithSacrifice(run, sourceIndex, mode === "eq" ? "equip" : mode === "gold" ? "gold_take" : "potion_use", slot)
      : mode === "eq"
        ? resolveInventoryActionWithSacrifice(run, sourceIndex, "equip", slot)
        : mode === "gold"
          ? resolveInventoryActionWithSacrifice(run, sourceIndex, "gold_take", slot)
          : resolveInventoryActionWithSacrifice(run, sourceIndex, "potion_use", slot);

  await ctx.answerCbQuery(T("ui.ok"));
  await showGameState(ctx, renderActionFeedbackI18n(msg, T));
});

bot.action(/duel_accept:(.+)/, async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const duelId = String(ctx.match[1]);
  const duel = await setDuelAccepted(duelId);
  const T = await tr(ctx);
  await ctx.answerCbQuery(T("ui.ok"));
  if (!duel) return;
  const link1 = await groupPlayLink(duel.chatId ?? userId, `duel_${duel.duelId}`);
  const kb = Markup.inlineKeyboard([[Markup.button.url(T("group.playTitle"), link1)]]);
  await editOrReply(ctx, `${T("duel.accepted")}\n\n${T("duel.startHint")}`, kb);
});

bot.action(/duel_decline:(.+)/, async (ctx) => {
  const duelId = String(ctx.match[1]);
  const T = await tr(ctx);
  await setDuelDeclined(duelId);
  await ctx.answerCbQuery(T("ui.ok"));
  await editOrReply(ctx, T("duel.declined"), await buildMainMenu(ctx));
});

bot.action("flush", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { run } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) return showHome(ctx);
  const msg = flushVisible(run);
  await ctx.answerCbQuery(T("ui.ok"));
  await showGameState(ctx, renderActionFeedbackI18n(msg, T));
});

// ── Shop ────────────────────────────────────────────────────────────────────

bot.action("menu:shop", async (ctx) => {
  await ctx.answerCbQuery((await tr(ctx))("ui.ok"));
  await showShop(ctx);
});

bot.action(/shop_buy:(.+)/, async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const key = String(ctx.match[1]);
  const T = await tr(ctx);
  const result = await purchaseAbility(userId, key);
  if (result === "insufficient_funds") {
    await ctx.answerCbQuery(T("shop.insufficientFunds"), { show_alert: true });
  } else if (result === "already_owned") {
    await ctx.answerCbQuery(T("shop.alreadyOwned"), { show_alert: true });
  } else {
    let name = key;
    try { name = T(`shop.abilities.${key}.name`); } catch {}
    await ctx.answerCbQuery(T("shop.purchaseOk", { name }));
    // Achievement: first shop purchase
    const added = await addAchievement(userId, "first_purchase");
    if (added) {
      let label = "first_purchase";
      try { label = T("achievements.first_purchase" as any); } catch {}
      try { await ctx.reply(`🏅 *${T("achievements.unlockedTitle" as any)}*\n${label}`, { parse_mode: "Markdown" }); } catch {}
    }
  }
  await showShop(ctx);
});

bot.action(/shop_equip:(.+)/, async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const key = String(ctx.match[1]);
  const T = await tr(ctx);
  const result = await toggleEquipAbility(userId, key);
  if (result === "max_equipped") {
    await ctx.answerCbQuery(T("shop.maxEquipped", { max: MAX_EQUIPPED }), { show_alert: true });
  } else {
    await ctx.answerCbQuery(T("ui.ok"));
  }
  await showShop(ctx);
});

// ── In-game abilities ────────────────────────────────────────────────────────

bot.action(/use_ability:(.+)/, async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { run } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) return showHome(ctx);
  const key = String(ctx.match[1]) as AbilityKey;

  // ShieldBash requires monster target selection
  if (key === "shield_bash") {
    const monsters = monsterIndexes(run);
    if (monsters.length === 0) {
      await ctx.answerCbQuery(T("ui.invalid"));
      return showGameState(ctx);
    }
    if (monsters.length === 1) {
      // Auto-target only monster
      const msg = useAbility(run, key, monsters[0]);
      await ctx.answerCbQuery(T("ui.ok"));
      return showGameState(ctx, renderActionFeedbackI18n(msg, T));
    }
    // Multiple monsters — show target menu
    const rows = monsters.map((idx) => [
      Markup.button.callback(T("buttons.target", { n: idx + 1 }), `ability_target:shield_bash:${idx}`)
    ]);
    rows.push([Markup.button.callback(T("ui.back"), "menu:state")]);
    await ctx.answerCbQuery(T("ui.ok"));
    await editOrReply(ctx, `${renderStateTextI18n(run, T)}\n\n${T("actions.chooseMonsterTarget")}`, Markup.inlineKeyboard(rows));
    return;
  }

  const msg = useAbility(run, key);
  if (msg?.key === "ui.abilityUsed") {
    await ctx.answerCbQuery(T("ui.abilityUsed"), { show_alert: true });
    return;
  }
  await ctx.answerCbQuery(T("ui.ok"));
  await showGameState(ctx, renderActionFeedbackI18n(msg, T));
});

// ── Accessories ──────────────────────────────────────────────────────────────

function formatAccessoryBonus(key: string, value: number): string {
  if (key === "luck_ring") return `+${Math.round(value * 100)}% золота`;
  if (key === "vitality_amulet") return `+${value} HP`;
  if (key === "sharpening_stone") return `+${value} ATK`;
  if (key === "reinforced_shield") return `+${value} DEF`;
  return `+${value}`;
}

async function showAccessoriesMenu(ctx: AnyCtx, feedback?: string) {
  const userId = ctx.from?.id;
  if (!userId) return;
  const s = await getOrCreateSession(userId, ctx.from);
  const T = await tr(ctx);
  const gold = s.user.totalGold ?? 0;
  const tiers = s.user.accessories ?? {};

  const sep = "━━━━━━━━━━━━━━━━━━";
  const lines: string[] = [
    "╔══════════════════════╗",
    `         ${T("accessories.title")}`,
    "╚══════════════════════╝",
    "",
    T("accessories.subtitle"),
    "",
    T("accessories.gold", { gold }),
    sep,
    ""
  ];

  const rows: any[] = [];

  for (const def of ACCESSORY_CATALOG) {
    const currentTier = tiers[def.key] ?? 0;
    const maxTier = def.bonuses.length;
    const nextCost = accessoryNextCost(def.key, currentTier);
    const nextBonusVal = accessoryNextBonus(def.key, currentTier);

    let name: string = def.key; let effect = "";
    try { name = T(`accessories.${def.key}.name` as any); } catch {}
    try { effect = T(`accessories.${def.key}.effect` as any); } catch {}

    const currentBonusStr = currentTier > 0
      ? formatAccessoryBonus(def.key, def.bonuses[currentTier - 1] ?? 0)
      : "—";

    lines.push(`${def.emoji} **${name}**   _${T("accessories.tier", { n: currentTier, max: maxTier })}_`);
    lines.push(`├ ${effect}`);
    lines.push(`└ ${T("accessories.currentBonus", { value: currentBonusStr })}`);
    lines.push("");

    if (nextCost !== undefined && nextBonusVal !== undefined) {
      const nextBonusStr = formatAccessoryBonus(def.key, nextBonusVal);
      const btnLabel = `${def.emoji} ${T("accessories.upgradeButton", { cost: nextCost, next: nextBonusStr })}`;
      rows.push([Markup.button.callback(btnLabel, `acc:up:${def.key}`)]);
    } else {
      rows.push([Markup.button.callback(`${def.emoji} ${name} — ${T("accessories.maxTier")}`, `acc:max:${def.key}`)]);
    }
  }

  if (feedback) lines.push(sep, "", feedback);
  rows.push([Markup.button.callback(T("accessories.back"), "menu:home")]);

  await editOrReply(ctx, lines.join("\n"), Markup.inlineKeyboard(rows));
}

bot.action("menu:accessories", async (ctx) => {
  await ctx.answerCbQuery((await tr(ctx))("ui.ok"));
  await showAccessoriesMenu(ctx);
});

bot.action(/acc:up:(.+)/, async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const T = await tr(ctx);
  const key = String(ctx.match[1]);

  const res = await upgradeAccessory(userId, key);
  if (!res.ok) {
    if (res.reason === "insufficient_funds") {
      await ctx.answerCbQuery(T("accessories.insufficientFunds"), { show_alert: true });
    } else {
      await ctx.answerCbQuery(T("ui.invalid"), { show_alert: true });
    }
    return;
  }

  let name = key;
  try { name = T(`accessories.${key}.name` as any); } catch {}
  const feedback = T("accessories.upgraded", { name, tier: res.newTier });
  await ctx.answerCbQuery(feedback);
  await showAccessoriesMenu(ctx, feedback);
});

bot.action(/acc:max:(.+)/, async (ctx) => {
  const T = await tr(ctx);
  await ctx.answerCbQuery(T("accessories.maxTier"), { show_alert: false });
});

// ── Gambling Den ─────────────────────────────────────────────────────────────

bot.action("menu:gambling", async (ctx) => {
  await ctx.answerCbQuery((await tr(ctx))("ui.ok"));
  await showGamblingDen(ctx);
});

bot.action(/gamble:bet:(.+)/, async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const s = await getOrCreateSession(userId, ctx.from);
  const gold = s.user.totalGold ?? 0;
  const action = String(ctx.match[1]);
  const current = getPendingBet(userId);

  let next = current;
  if (action === "reset")    next = DEFAULT_BET;
  else if (action === "max") next = Math.max(MIN_BET_LOCAL, gold);
  else {
    const delta = parseInt(action, 10);
    if (!Number.isNaN(delta)) next = current + delta;
  }
  setPendingBet(userId, next, gold);
  await ctx.answerCbQuery();
  await showGamblingDen(ctx);
});

bot.action("gamble:noop", async (ctx) => {
  await ctx.answerCbQuery((await tr(ctx))("gambling.insufficientFunds"), { show_alert: true });
});

bot.action("gamble:roll", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const T = await tr(ctx);
  const betAmount = getPendingBet(userId);

  const res = await gamblingRoll(userId, betAmount);
  if (!res.ok) {
    await ctx.answerCbQuery(T("gambling.insufficientFunds"), { show_alert: true });
    return;
  }

  // Achievement: high roller (placed >= 200g bet)
  if (betAmount >= 200) void addAchievement(userId, "high_roller");
  // Achievement: jackpot of any kind
  if (res.outcome === "jackpot" || res.outcome === "mega_jackpot") {
    const added = await addAchievement(userId, "lucky_gambler");
    if (added) {
      let label = "lucky_gambler";
      try { label = T("achievements.lucky_gambler" as any); } catch {}
      try { await bot.telegram.sendMessage(userId, `🏅 *${T("achievements.unlockedTitle" as any)}*\n${label}`, { parse_mode: "Markdown" }); } catch {}
    }
  }

  let resultLine: string;
  const rollStr = `${T("gambling.rollTitle", { roll: res.roll })}`;
  if (res.outcome === "lose") {
    resultLine = `${rollStr}\n${T("gambling.lose", { bet: betAmount })}`;
  } else if (res.outcome === "win") {
    resultLine = `${rollStr}\n${T("gambling.win", { profit: res.net })}`;
  } else if (res.outcome === "jackpot") {
    resultLine = `${rollStr}\n${T("gambling.jackpot", { profit: res.net })}`;
  } else {
    resultLine = `${rollStr}\n${T("gambling.mega_jackpot", { profit: res.net })}`;
  }
  resultLine += `\n${T("gambling.newBalance", { gold: res.newTotal })}`;

  await ctx.answerCbQuery();
  await showGamblingDen(ctx, resultLine);
});

bot.action("gamble:box", async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const T = await tr(ctx);

  const res = await gamblingMysteryBox(userId);
  if (!res.ok) {
    await ctx.answerCbQuery(T("gambling.insufficientFunds"), { show_alert: true });
    return;
  }

  const tierKeys: Record<string, string> = {
    empty:   "gambling.boxEmpty",
    small:   "gambling.boxSmall",
    medium:  "gambling.boxMedium",
    big:     "gambling.boxBig",
    jackpot: "gambling.boxJackpot",
    mega:    "gambling.boxMega"
  };
  const msgKey = tierKeys[res.tier] ?? "gambling.boxEmpty";
  let prizeLine: string;
  try { prizeLine = T(msgKey as any, { gold: res.payout }); } catch { prizeLine = `+${res.payout}`; }

  // Jackpot achievement on mega tier
  if (res.tier === "mega" || res.tier === "jackpot") {
    const added = await addAchievement(userId, "lucky_gambler");
    if (added) {
      let label = "lucky_gambler";
      try { label = T("achievements.lucky_gambler" as any); } catch {}
      try { await bot.telegram.sendMessage(userId, `🏅 *${T("achievements.unlockedTitle" as any)}*\n${label}`, { parse_mode: "Markdown" }); } catch {}
    }
  }

  const resultLine = `${T("gambling.boxOpening")}\n\n${prizeLine}\n${T("gambling.newBalance", { gold: res.newTotal })}`;
  await ctx.answerCbQuery();
  await showGamblingDen(ctx, resultLine);
});

bot.action(/ability_target:shield_bash:(\d+)/, async (ctx) => {
  const userId = ctx.from?.id;
  if (!userId) return;
  const { run } = getActiveRun(userId);
  const T = await tr(ctx);
  if (!run) return showHome(ctx);
  const targetIdx = Number(ctx.match[1]);
  const msg = useAbility(run, "shield_bash", targetIdx);
  await ctx.answerCbQuery(T("ui.ok"));
  await showGameState(ctx, renderActionFeedbackI18n(msg, T));
});

bot.catch(async (err, ctx) => {
  console.error("Bot error", err);
  try {
    const T = await tr(ctx);
    await ctx.reply(T("ui.invalid"));
  } catch {
    // ignore
  }
});

async function launchWithRetry(delayMs = 0): Promise<void> {
  if (delayMs > 0) {
    console.log(`Waiting ${delayMs / 1000}s before retrying...`);
    await new Promise((r) => setTimeout(r, delayMs));
  }
  try {
    await bot.launch();
    console.log("Bot started");
    initAdminLog(bot.telegram);
    void logBotStart();
  } catch (err: any) {
    if (err?.response?.error_code === 409) {
      console.warn("409 Conflict: another instance is polling. Retrying in 15s...");
      return launchWithRetry(15_000);
    }
    throw err;
  }
}

launchWithRetry();

process.once("SIGINT", () => bot.stop("SIGINT"));
process.once("SIGTERM", () => bot.stop("SIGTERM"));

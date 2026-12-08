import type { CardAction, RunState } from "../game/types.js";
import { getCardActions, monsterIndexes } from "../game/engine.js";
import { flushVisible, resolveCardAction } from "../game/engine.js";
import { shortCard } from "../game/render.js";

// ── Costs & limits ────────────────────────────────────────────────────────────

export const HINT_COST           = 5;
export const AUTOPLAY_COST_NORMAL = 15;
export const AUTOPLAY_COST_DAILY  = 20;
export const HINT_LIMIT           = 3;
export const AUTOPLAY_LIMIT       = 1;

// ── Internal types ────────────────────────────────────────────────────────────

type Move =
  | { type: "card"; cardIndex: number; action: CardAction; targetIndex?: number }
  | { type: "flush" };

// ── State evaluation ──────────────────────────────────────────────────────────

function scoreState(state: RunState): number {
  // Favour gold and surviving HP; penalise damage taken (missing HP)
  return state.gold * 2 + state.hp * 1.5 + state.inventory.length * 0.5;
}

function cloneState(state: RunState): RunState {
  return JSON.parse(JSON.stringify(state));
}

// ── Move generation ───────────────────────────────────────────────────────────

function getAllMoves(state: RunState): Move[] {
  const moves: Move[] = [];
  const monsters = monsterIndexes(state);

  state.visible.forEach((_card, cardIndex) => {
    const actions = getCardActions(state, cardIndex);
    for (const action of actions) {
      if (action === "weapon_use") {
        // weapon_use requires a monster target
        for (const monsterIndex of monsters) {
          if (monsterIndex !== cardIndex) {
            moves.push({ type: "card", cardIndex, action, targetIndex: monsterIndex });
          }
        }
      } else {
        moves.push({ type: "card", cardIndex, action });
      }
    }
  });

  // Flush as fallback
  if (state.deck.length > 0 && state.visible.length > 0) {
    moves.push({ type: "flush" });
  }

  return moves;
}

function applyMoveToClone(state: RunState, move: Move): RunState {
  const s = cloneState(state);
  if (move.type === "flush") {
    flushVisible(s);
  } else {
    resolveCardAction(s, move.cardIndex, move.action, move.targetIndex);
  }
  return s;
}

// ── Best-move picker ──────────────────────────────────────────────────────────

export function getBestMove(state: RunState): Move | null {
  const moves = getAllMoves(state);
  if (moves.length === 0) return null;

  const baseScore = scoreState(state);

  // Prefer non-monster card options over flush
  const hasNonMonsterCardOption = moves.some((m) => {
    if (m.type !== "card") return false;
    const card = state.visible[m.cardIndex];
    return card?.type !== "monster";
  });

  let bestMove: Move = moves[0]!;
  let bestDelta = -Infinity;

  for (const move of moves) {
    // Skip flush if better options exist
    if (move.type === "flush" && hasNonMonsterCardOption) continue;

    try {
      const after = applyMoveToClone(state, move);
      const delta = scoreState(after) - baseScore;
      if (delta > bestDelta) {
        bestDelta = delta;
        bestMove = move;
      }
    } catch {
      // Skip moves that throw (e.g. invalid state)
    }
  }

  return bestMove;
}

// ── Labels ────────────────────────────────────────────────────────────────────

const ACTION_LABELS: Record<string, Record<string, string>> = {
  uk: {
    monster_attack: "⚔️ атака",
    monster_tank:   "🛡 прийняти удар",
    weapon_use:     "⚔️ зброя → монстр",
    equip:          "🎒 екіпірувати",
    sell:           "💰 продати",
    store:          "📦 сховати",
    potion_use:     "🧪 випити",
    gold_take:      "💰 взяти",
    gold_ignore:    "❌ ігнорувати",
    trap_trigger:   "⚠️ активувати пастку",
    relic_take:     "💎 підібрати реліквію"
  },
  en: {
    monster_attack: "⚔️ attack",
    monster_tank:   "🛡 take hit",
    weapon_use:     "⚔️ weapon → monster",
    equip:          "🎒 equip",
    sell:           "💰 sell",
    store:          "📦 store",
    potion_use:     "🧪 drink",
    gold_take:      "💰 take",
    gold_ignore:    "❌ ignore",
    trap_trigger:   "⚠️ trigger trap",
    relic_take:     "💎 pick up relic"
  }
};

function actionLabel(action: CardAction, lang: string): string {
  return (ACTION_LABELS[lang] ?? ACTION_LABELS["uk"]!)[action] ?? action;
}

function moveLabel(state: RunState, move: Move, lang: string): string {
  if (move.type === "flush") return "⚡ Флаш";
  const card = state.visible[move.cardIndex];
  const cardStr = card ? shortCard(card) : "?";
  return `${actionLabel(move.action, lang)} [${move.cardIndex + 1}] ${cardStr}`;
}

// ── Public: Hint ──────────────────────────────────────────────────────────────

export type HintResult = {
  isFlush?: boolean;
  cardIndex?: number;
  action?: CardAction;
  actionLabel: string;
  cardLabel: string;
};

export function computeHint(state: RunState, lang = "uk"): HintResult | null {
  const move = getBestMove(state);
  if (!move) return null;

  if (move.type === "flush") {
    return { isFlush: true, actionLabel: "⚡ Флаш", cardLabel: "" };
  }

  const card = state.visible[move.cardIndex];
  return {
    cardIndex:   move.cardIndex,
    action:      move.action,
    actionLabel: actionLabel(move.action, lang),
    cardLabel:   card ? shortCard(card) : "?"
  };
}

// ── Public: AutoPlay ──────────────────────────────────────────────────────────

export type AutoPlayResult = {
  steps:    string[];
  finalHp:  number;
  finalGold: number;
  survived: boolean;
};

/** Applies best moves to `state` in-place until game over. Returns step log. */
export function runAutoPlay(state: RunState, lang = "uk"): AutoPlayResult {
  const steps: string[] = [];
  let safety = 200;

  while (!state.isDead && !state.isWon && safety-- > 0) {
    const move = getBestMove(state);
    if (!move) break;

    steps.push(moveLabel(state, move, lang));

    if (move.type === "flush") {
      flushVisible(state);
    } else {
      resolveCardAction(state, move.cardIndex, move.action, move.targetIndex);
    }
  }

  return {
    steps,
    finalHp:   state.hp,
    finalGold: state.gold,
    survived:  state.isWon && !state.isDead
  };
}

// ── Pack sizing ───────────────────────────────────────────────────────────────

/** Minimum star pack to buy so that (have + pack) >= cost. Rounds up to nearest 5. */
export function calcPackSize(cost: number, have: number): number {
  const needed = Math.max(0, cost - have);
  return Math.max(5, Math.ceil(needed / 5) * 5);
}

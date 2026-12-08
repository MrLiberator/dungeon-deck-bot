import type { Card, GameMsg, RunState } from "./types.js";
import { buildDungeonDeck } from "./deck.js";

export const VISIBLE_COUNT = 4;

export function pushLog(state: RunState, key: string, vars?: Record<string, string | number>) {
  state.log.push({ kind: "i18n", key, vars });
}

function enforceTableVariety(state: RunState): void {
  if (state.visible.length < VISIBLE_COUNT) return;
  if (!state.visible.every((c) => c.type === "monster")) return;
  const nonMonsterIdx = state.deck.findIndex((c) => c.type !== "monster");
  if (nonMonsterIdx < 0) return;
  const tableIdx = Math.floor(Math.random() * state.visible.length);
  const replacement = state.deck.splice(nonMonsterIdx, 1)[0]!;
  const displaced = (state.visible as Card[]).splice(tableIdx, 1, replacement)[0]!;
  state.deck.push(displaced);
}

export function drawNewRound(state: RunState): void {
  if (state.buffs?.peekActive) state.buffs.peekActive = 0;

  // Poison tick: deal 1 HP at the start of each new round
  if (state.buffs?.poisoned && state.buffs.poisoned > 0) {
    state.hp = Math.max(0, state.hp - 1);
    state.buffs.poisoned -= 1;
    state.runStats.damageTakenTotal += 1;
    pushLog(state, "events.poisonTick", { hp: state.hp, maxHp: state.maxHp, remaining: state.buffs.poisoned });
    // If player dies from poison, mark dead before drawing cards
    if (state.hp <= 0) {
      state.hp = 0;
      state.isDead = true;
      pushLog(state, "game.youDied");
      return;
    }
  }

  while (!state.isDead && state.visible.length < VISIBLE_COUNT && state.deck.length > 0) {
    const next = state.deck.shift()!;
    state.visible.push(next);
    state.depth += 1;
  }
  enforceTableVariety(state);
  if (state.visible.length > 0) {
    state.round += 1;
    pushLog(state, "events.newRound", { n: state.round });
  }
}

export function startFirstRound(state: RunState): void {
  drawNewRound(state);
}

export function advanceRoundIfNeeded(state: RunState): GameMsg | undefined {
  if (state.isDead || state.isWon) return undefined;

  if (state.hp <= 0) {
    // Survivor's Charm: save from death once per run
    if (state.buffs.relics?.includes("survivors_charm") && !state.buffs.survivorUsed) {
      state.hp = 1;
      state.buffs.survivorUsed = true;
      pushLog(state, "events.survivorCharm");
    } else {
      state.hp = 0;
      state.isDead = true;
      pushLog(state, "game.youDied");
      return { key: "game.youDied" };
    }
  }

  if (state.visible.length <= 1) {
    if (state.deck.length > 0) {
      drawNewRound(state);
      return { key: "events.roundEnded" };
    }

    if (state.visible.length === 0) {
      if (state.isAbyss) {
        // Endless mode: regenerate a fresh deck and keep going
        const cycle = (state.abyssCycle ?? 1) + 1;
        state.abyssCycle = cycle;
        const newSeed = ((state.abyssSeed ?? 0) ^ (cycle * 0x9e3779b9)) >>> 0;
        state.deck = buildDungeonDeck(newSeed);
        state.discard = [];
        drawNewRound(state);
        pushLog(state, "events.abyssNewCycle", { n: cycle });
        return { key: "events.abyssNewCycle", vars: { n: cycle } };
      }
      state.isWon = true;
      pushLog(state, "game.youWon");
      return { key: "game.youWon" };
    }
  }

  return undefined;
}

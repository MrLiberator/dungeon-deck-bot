import { loadDuels, saveDuels } from "../storage/repo.js";
import type { DuelRecord } from "../storage/models.js";

function duelId(): string {
  return `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function createDuel(params: { chatId?: number; player1: number; player2: number }): Promise<DuelRecord> {
  const data = await loadDuels();
  if (!("duels" in data) || !Array.isArray(data.duels)) data.duels = [];
  const id = duelId();
  const seed = (params.player1 ^ params.player2 ^ Date.now()) >>> 0;
  const d: DuelRecord = {
    duelId: id,
    chatId: params.chatId,
    player1: params.player1,
    player2: params.player2,
    seed,
    createdAt: Date.now(),
    results: {}
  };
  data.duels.push(d);
  await saveDuels(data);
  return d;
}

export async function setDuelAccepted(duelId: string): Promise<DuelRecord | null> {
  const data = await loadDuels();
  const d = data.duels?.find((x) => x.duelId === duelId);
  if (!d) return null;
  d.acceptedAt = Date.now();
  d.declinedAt = undefined;
  await saveDuels(data);
  return d;
}

export async function setDuelDeclined(duelId: string): Promise<DuelRecord | null> {
  const data = await loadDuels();
  const d = data.duels?.find((x) => x.duelId === duelId);
  if (!d) return null;
  d.declinedAt = Date.now();
  await saveDuels(data);
  return d;
}

export async function getDuel(duelId: string): Promise<DuelRecord | null> {
  const data = await loadDuels();
  return data.duels?.find((x) => x.duelId === duelId) ?? null;
}

export async function recordDuelResult(duelId: string, userId: number, gold: number, survived: boolean): Promise<DuelRecord | null> {
  const data = await loadDuels();
  const d = data.duels?.find((x) => x.duelId === duelId);
  if (!d) return null;
  d.results[String(userId)] = { gold, survived, finishedAt: Date.now() };
  await saveDuels(data);
  return d;
}


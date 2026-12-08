import { CHATS_PATH, DAILY_PATH, DUELS_PATH, GAME_LOGS_PATH, RUNS_PATH, USERS_PATH } from "./paths.js";
import { loadJSON, saveJSON } from "./jsonStore.js";
import type { ChatsFile, DailyFile, DuelsFile, GameLogRecord, GameLogsFile, RunsFile, UsersFile } from "./models.js";

const defaults = {
  users: { users: [] } satisfies UsersFile,
  chats: { chats: [] } satisfies ChatsFile,
  runs: { runs: [] } satisfies RunsFile,
  duels: { duels: [] } satisfies DuelsFile,
  daily: { state: null } satisfies DailyFile,
  gameLogs: { logs: [] } satisfies GameLogsFile
};

export async function loadUsers(): Promise<UsersFile> {
  return loadJSON(USERS_PATH, defaults.users);
}
export async function saveUsers(data: UsersFile): Promise<void> {
  return saveJSON(USERS_PATH, data);
}

export async function loadChats(): Promise<ChatsFile> {
  return loadJSON(CHATS_PATH, defaults.chats);
}
export async function saveChats(data: ChatsFile): Promise<void> {
  return saveJSON(CHATS_PATH, data);
}

export async function loadRuns(): Promise<RunsFile> {
  return loadJSON(RUNS_PATH, defaults.runs);
}
export async function saveRuns(data: RunsFile): Promise<void> {
  return saveJSON(RUNS_PATH, data);
}

export async function loadDuels(): Promise<DuelsFile> {
  return loadJSON(DUELS_PATH, defaults.duels);
}
export async function saveDuels(data: DuelsFile): Promise<void> {
  return saveJSON(DUELS_PATH, data);
}

export async function loadDaily(): Promise<DailyFile> {
  return loadJSON(DAILY_PATH, defaults.daily);
}
export async function saveDaily(data: DailyFile): Promise<void> {
  return saveJSON(DAILY_PATH, data);
}

export async function appendGameLog(record: GameLogRecord): Promise<void> {
  const data = await loadJSON<GameLogsFile>(GAME_LOGS_PATH, defaults.gameLogs);
  if (!Array.isArray(data.logs)) data.logs = [];
  data.logs.push(record);
  await saveJSON(GAME_LOGS_PATH, data);
}


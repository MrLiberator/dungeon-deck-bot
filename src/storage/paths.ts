import { fileURLToPath } from "node:url";

export const DATA_DIR = fileURLToPath(new URL("../../data/", import.meta.url));

export const USERS_PATH = fileURLToPath(new URL("../../data/users.json", import.meta.url));
export const CHATS_PATH = fileURLToPath(new URL("../../data/chats.json", import.meta.url));
export const RUNS_PATH = fileURLToPath(new URL("../../data/runs.json", import.meta.url));
export const DUELS_PATH = fileURLToPath(new URL("../../data/duels.json", import.meta.url));
export const DAILY_PATH = fileURLToPath(new URL("../../data/daily.json", import.meta.url));
export const GAME_LOGS_PATH = fileURLToPath(new URL("../../data/game_logs.json", import.meta.url));


import type { UserRecord } from "../storage/models.js";
import { loadUsers } from "../storage/repo.js";

export async function getUserNameMap(userIds: number[]): Promise<Map<number, string>> {
  const ids = new Set(userIds);
  const data = await loadUsers();
  const map = new Map<number, string>();
  for (const u of (data.users ?? []) as UserRecord[]) {
    if (ids.has(u.userId)) map.set(u.userId, u.name);
  }
  return map;
}


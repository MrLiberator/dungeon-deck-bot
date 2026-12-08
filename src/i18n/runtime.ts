import { makeTranslator } from "./index.js";
import type { Lang } from "./index.js";

let langResolver: (userId: number) => Lang = () => "uk";

export function setLangResolver(fn: (userId: number) => Lang) {
  langResolver = fn;
}

export function t(userId: number, key: string, vars?: Record<string, string | number>): string {
  const lang = langResolver(userId) ?? "uk";
  const tr = makeTranslator(lang);
  return tr(key, vars);
}

export function trForUser(userId: number) {
  const lang = langResolver(userId) ?? "uk";
  return makeTranslator(lang);
}


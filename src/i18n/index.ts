import { en } from "./en.js";
import { uk } from "./uk.js";

export type Lang = "uk" | "en";

const dict = { uk, en } as const;

function getPath(obj: any, key: string): unknown {
  const parts = key.split(".");
  let cur: any = obj;
  for (const p of parts) {
    if (!cur || typeof cur !== "object" || !(p in cur)) return undefined;
    cur = cur[p];
  }
  return cur;
}

export type Translate = (key: string, vars?: Record<string, string | number>) => string;

export function makeTranslator(lang: Lang): Translate {
  return (key, vars) => {
    const primary = getPath(dict[lang], key);
    const fallback = getPath(dict.uk, key);
    const raw = (typeof primary === "string" ? primary : typeof fallback === "string" ? fallback : key) as string;
    if (!vars) return raw;
    return raw.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]!) : `{${k}}`));
  };
}


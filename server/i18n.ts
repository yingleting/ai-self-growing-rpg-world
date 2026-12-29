import { readConfig } from "./config.ts";
import { asLang, t as translate, type Lang } from "./lang.ts";

let override: Lang | null = null;

export function setLangForTest(lang: Lang | null): void {
  override = lang;
}

export function currentLang(): Lang {
  if (override) return override;
  try {
    return asLang(readConfig().lang);
  } catch {
    return "en";
  }
}

export function t(key: string, vars?: Record<string, string | number>): string {
  return translate(currentLang(), key, vars);
}

export type { Lang };
export { asLang };

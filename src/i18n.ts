import { asLang, t as translate, type Lang } from "../server/lang.ts";

export type { Lang };

export function t(lang: Lang, key: string, vars?: Record<string, string | number>): string {
  return translate(asLang(lang), key, vars);
}

import { get, run } from "./db.ts";
import { currentLang } from "./i18n.ts";
import { looksHan, translitTo } from "./tools/translit.ts";

type Field = "name" | "hero_name" | "skill_a_name" | "skill_b_name" | "charge_name" | "affix_name" | "affix_skill_name" | "skill_name";

const TABLES: Record<string, Field[]> = {
  worlds: ["name", "hero_name", "skill_a_name", "skill_b_name", "charge_name"],
  regions: ["name"],
  npcs: ["name"],
  items: ["name", "affix_name", "affix_skill_name"],
  props: ["name"],
  monsters: ["name", "skill_a_name", "skill_b_name", "charge_name"],
  monster_kinds: ["name", "skill_name", "charge_name"],
  player: ["name", "skill_a_name", "skill_b_name", "charge_name"],
};

export function shown(table: string, id: string | number, field: Field = "name"): string {
  const allowed = TABLES[table];
  if (!allowed?.includes(field)) return "";
  const row = get<Record<string, string>>(`SELECT ${field} AS name, ${field}_zh AS name_zh, ${field}_en AS name_en FROM ${table} WHERE id = ?`, id);
  if (!row?.name && !row?.name_zh && !row?.name_en) return "";
  return displayOf(table, id, field, row.name ?? "", row.name_zh ?? "", row.name_en ?? "");
}

export function shownRow(table: string, id: string | number, row: { name?: string; name_zh?: string; name_en?: string }, field: Field = "name"): string {
  return displayOf(table, id, field, row.name ?? "", row.name_zh ?? "", row.name_en ?? "");
}

export function fillPair(name: string): { zh: string; en: string } {
  const raw = name.trim();
  if (!raw) return { zh: "", en: "" };
  if (looksHan(raw)) return { zh: raw, en: translitTo(raw, "en") };
  return { zh: translitTo(raw, "zh"), en: raw };
}

function displayOf(table: string, id: string | number, field: Field, name: string, zh: string, en: string): string {
  const lang = currentLang();
  const have = lang === "zh" ? zh : en;
  if (have) return have;
  const source = zh || en || name;
  if (!source) return "";
  const made = sourceLang(source) === lang ? source : translitTo(source, lang);
  const nextZh = lang === "zh" ? made : zh || (looksHan(source) ? source : "");
  const nextEn = lang === "en" ? made : en || (!looksHan(source) ? source : "");
  run(`UPDATE ${table} SET ${field}_zh = ?, ${field}_en = ? WHERE id = ?`, nextZh || zh, nextEn || en, id);
  return made;
}

function sourceLang(name: string): "zh" | "en" {
  return looksHan(name) ? "zh" : "en";
}

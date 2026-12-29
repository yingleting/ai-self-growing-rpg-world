import { SKILLS, skillText } from "../skills.ts";
import { completeJson } from "../llm.ts";
import { currentLang, t } from "../i18n.ts";
import { t as translate, type Lang } from "../lang.ts";
import { text } from "../util.ts";
import { toPinyinName } from "./pinyin.ts";

export type NameKind = "world" | "region" | "person" | "item" | "prop" | "monster" | "skill" | "affix";

export type NameSlot = {
  kind: NameKind;
  hint: string;
};

export type NameContext = {
  pitch: string;
  tone: string;
  truths: string[];
  avoid?: string[];
  lang?: Lang;
};

const STOP = new Set("的一是有在了和与或个也就都而把被这那你我他她它不没要会能可很又还让向从对".split(""));

export async function nameBatch(ctx: NameContext, slots: NameSlot[]): Promise<string[]> {
  if (!slots.length) return [];
  const started = Date.now();
  try {
    const used = new Set((ctx.avoid ?? []).map((name) => name.trim()).filter(Boolean));
    let got = await ask(ctx, slots, false);
    if (got.filter(Boolean).length !== slots.length) {
      const again = await ask(ctx, slots, true);
      got = slots.map((_, index) => got[index] || again[index] || "");
    }
    const names = slots.map((slot, index) => {
      const given = got[index];
      if (given && !used.has(given)) {
        used.add(given);
        return given;
      }
      const made = fillName(ctx, slot, index, used);
      used.add(made);
      return made;
    });
    console.log(`[gen] 起名 ${slots[0]?.kind ?? ""}×${slots.length} ${Date.now() - started}ms`);
    return names;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`[gen] 起名 ${slots[0]?.kind ?? ""}×${slots.length} 失败 ${Date.now() - started}ms ${message.slice(0, 120)}`);
    throw error;
  }
}

export async function nameGaps(ctx: NameContext, slots: NameSlot[], prefer: string[]): Promise<string[]> {
  const pending: NameSlot[] = [];
  const indexes: number[] = [];
  slots.forEach((slot, index) => {
    if (!text(prefer[index], "")) {
      pending.push(slot);
      indexes.push(index);
    }
  });
  const named = pending.length
    ? await nameBatch(
        { ...ctx, avoid: [...(ctx.avoid ?? []), ...prefer.map((name) => text(name, "")).filter(Boolean)] },
        pending,
      )
    : [];
  const out = slots.map((_, index) => text(prefer[index], ""));
  indexes.forEach((index, nth) => {
    out[index] = named[nth] || "";
  });
  return out;
}

export function fillName(ctx: NameContext, slot: NameSlot, index: number, used: Set<string>): string {
  const lang = ctx.lang ?? currentLang();
  const pieces = sourcePieces(ctx, lang);
  for (let hop = 0; hop < pieces.length + 24; hop += 1) {
    const stem = stemAt(pieces, index + hop, lang);
    const plain = shape(slot, stem, "", lang);
    if (plain && !used.has(plain)) return plain;
    const marked = shape(slot, stem, mark(hop + 1, lang), lang);
    if (marked && !used.has(marked)) return marked;
  }
  const last = shape(slot, t("name.unnamed"), mark(index + 1, lang), lang);
  return used.has(last) ? `${last}${index + 1}` : last;
}

function sourcePieces(ctx: NameContext, lang: Lang): string[] {
  const raw = [ctx.pitch, ctx.tone, ...ctx.truths].join(lang === "zh" ? "" : " ");
  if (lang === "zh") {
    const chars = [...raw].filter((ch) => /[\u4e00-\u9fff]/.test(ch) && !STOP.has(ch));
    if (chars.length >= 2) return chars;
  }
  const words = [ctx.pitch, ctx.tone, ...ctx.truths]
    .join(" ")
    .split(/[^\p{L}\p{N}]+/u)
    .map((word) => word.trim())
    .filter((word) => word.length > 1);
  if (lang === "en") {
    const latin = words.filter((word) => /[A-Za-z]/.test(word));
    if (latin.length) return latin.map(titleWord);
    const hans = [...[ctx.pitch, ctx.tone, ...ctx.truths].join("")].filter((ch) => /[\u4e00-\u9fff]/.test(ch) && !STOP.has(ch));
    const roman = hans.map((ch) => titleWord(toPinyinName(ch))).filter(Boolean);
    if (roman.length) return roman;
  }
  return words.length ? words : [t("name.unnamed")];
}

function stemAt(pieces: string[], index: number, lang: Lang): string {
  const piece = pieces[index % pieces.length] ?? t("name.unnamed");
  if (lang === "en") {
    if (piece.length > 1) return titleWord(piece).slice(0, 12);
    const next = pieces[(index + 1) % pieces.length] ?? "";
    return titleWord(`${piece} ${next}`.trim()).slice(0, 16);
  }
  if (piece.length > 1) return piece.slice(0, 4);
  const next = pieces[(index + 1) % pieces.length] ?? "";
  return `${piece}${next}`.slice(0, 4);
}

function shape(slot: NameSlot, stem: string, extra: string, lang: Lang): string {
  if (lang === "en") {
    const body = `${stem}${extra ? ` ${extra}` : ""}`.replace(/\s+/g, " ").trim().slice(0, 24);
    if (slot.kind === "world") return /(?:Realm|Land|Isle)$/i.test(body) ? body : `${body} Realm`;
    if (slot.kind === "region" && slot.hint === "town") return /(?:Town|City)$/i.test(body) ? body : `${body} Town`;
    if (slot.kind === "region" && slot.hint === "village") return /Village$/i.test(body) ? body : `${body} Village`;
    if (slot.kind === "region") return body.replace(/\s+(?:Town|City|Village|Realm)$/i, "") || body;
    if (slot.kind === "person") return (body.replace(/\s+(?:Town|City|Village|Realm)$/i, "") || body).slice(0, 16);
    return body.slice(0, 24);
  }
  const body = `${stem}${extra}`.slice(0, 8);
  if (slot.kind === "world") return /[界岛星洲]$/.test(body) ? body : `${body}界`;
  if (slot.kind === "region" && slot.hint === "town") return /[城市]$/.test(body) ? body : `${body}城`;
  if (slot.kind === "region" && slot.hint === "village") return /镇$/.test(body) ? body : `${body}镇`;
  if (slot.kind === "region") return body.replace(/[城镇]$/u, "") || body;
  if (slot.kind === "person") return (body.replace(/[城镇界]$/u, "") || body).slice(0, 3);
  return body.slice(0, 8);
}

function mark(n: number, lang: Lang): string {
  if (lang === "en") return n <= 0 ? "" : String(n);
  const digit = "零一二三四五六七八九";
  if (n <= 0) return "";
  if (n < 10) return digit[n] ?? "";
  if (n === 10) return "十";
  if (n < 20) return `十${digit[n - 10] ?? ""}`;
  const tens = Math.floor(n / 10);
  const ones = n % 10;
  return `${digit[tens] ?? ""}${tens === 1 ? "" : ""}十${ones ? digit[ones] ?? "" : ""}`.replace(/^一十/, "十");
}

async function ask(ctx: NameContext, slots: NameSlot[], retry: boolean): Promise<string[]> {
  const lang = ctx.lang ?? currentLang();
  const data = await completeJson(skillText("name", lang), prompt(ctx, slots, retry, lang));
  const names = data && typeof data === "object" && Array.isArray((data as { names?: unknown }).names)
    ? (data as { names: unknown[] }).names
    : [];
  return slots.map((slot, index) => clean(names[index], slot.kind, lang));
}

function prompt(ctx: NameContext, slots: NameSlot[], retry: boolean, lang: Lang): string {
  const lines = slots.map((slot, index) => `${index + 1}. ${label(slot, lang)}`);
  if (lang === "en") {
    return [
      `World: ${ctx.pitch.trim() || "the player wrote nothing"}`,
      `Tone: ${ctx.tone.trim() || "none"}`,
      `Already true: ${ctx.truths.filter(Boolean).join("; ") || "none"}`,
      `Do not reuse these names: ${(ctx.avoid ?? []).filter(Boolean).join(", ") || "none"}`,
      `Give ${slots.length} English-style names in order. Spaces are allowed:`,
      lines.join("\n"),
      retry ? "The last count was short. Fill the same slots and return only those names." : "",
    ]
      .filter(Boolean)
      .join("\n");
  }
  return [
    `世界观：${ctx.pitch.trim() || "玩家没写"}`,
    `调子：${ctx.tone.trim() || "没有"}`,
    `已经成立的事：${ctx.truths.filter(Boolean).join("；") || "没有"}`,
    `不要再用这些名字：${(ctx.avoid ?? []).filter(Boolean).join("、") || "没有"}`,
    `按顺序起 ${slots.length} 个中文名字：`,
    lines.join("\n"),
    retry ? "上一次数量不够。按上面的位置补全，只返回这些名字。" : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function label(slot: NameSlot, lang: Lang): string {
  if (slot.kind === "world") return translate(lang, "name.world");
  if (slot.kind === "region" && slot.hint === "town") return translate(lang, "name.town");
  if (slot.kind === "region" && slot.hint === "village") return translate(lang, "name.village");
  if (slot.kind === "region") return translate(lang, "name.wild");
  if (slot.kind === "person") return translate(lang, "name.person", { hint: slot.hint });
  if (slot.kind === "item") return translate(lang, "name.item", { hint: slot.hint });
  if (slot.kind === "prop") return translate(lang, "name.prop", { hint: slot.hint });
  if (slot.kind === "skill") return translate(lang, "name.skill", { hint: slot.hint });
  if (slot.kind === "affix") return translate(lang, "name.affix", { hint: slot.hint });
  return translate(lang, "name.monster", { hint: slot.hint });
}

function clean(value: unknown, kind: NameKind, lang: Lang): string {
  const raw = text(value, "");
  if (!raw) return "";
  if (lang === "en") {
    const name = raw.replace(/\s+/g, " ").trim();
    const max = kind === "person" ? 24 : 32;
    return name.slice(0, max);
  }
  const name = raw.replace(/\s+/g, "");
  const max = kind === "person" ? 8 : 12;
  return name.slice(0, max);
}

function titleWord(word: string): string {
  if (!word) return "";
  return word.slice(0, 1).toUpperCase() + word.slice(1).toLowerCase();
}

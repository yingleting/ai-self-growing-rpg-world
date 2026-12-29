import { get } from "./db.ts";
import { startSpot } from "./chain.ts";
import { t } from "./i18n.ts";
import { CHARGE_GAIN, effectHint, isEffect } from "./moves.ts";
import { shown } from "./shown.ts";
import { json, type Player } from "./util.ts";

type Cell = { ch: string; kind: string };

export type Hint = { id: string; text: string };

const GLYPH: Record<string, string> = {
  "*": "glyph.you",
  "-": "glyph.town",
  '"': "glyph.village",
  "~": "glyph.wild",
  "+": "glyph.block",
  $: "glyph.shop",
  p: "glyph.npc",
  "%": "glyph.prop",
  w: "glyph.mob",
  W: "glyph.boss",
  "<": "glyph.west",
  ">": "glyph.east",
  "^": "glyph.north",
  v: "glyph.south",
  "·": "glyph.fog",
};

const FIRST_MAP = new Set(["*", "-", '"', "~", "+", "p", "$"]);

export function glyphTable(): Array<[string, string]> {
  return [
    ["*", t("legend.you")],
    ["-", t("legend.town")],
    ['"', t("legend.village")],
    ["~", t("legend.wild")],
    ["+", t("legend.block")],
    ["$", t("legend.shop")],
    ["p", t("legend.npc")],
    ["%", t("legend.prop")],
    ["w", t("legend.mob")],
    ["W", t("legend.boss")],
    ["<", t("legend.west")],
    [">", t("legend.east")],
    ["^", t("legend.north")],
    ["v", t("legend.south")],
    ["·", t("legend.fog")],
    [t("legend.quest"), t("legend.questNote")],
  ];
}

export function glyphLegendText(): string {
  return glyphTable()
    .map(([ch, name]) => `${ch}  ${name}`)
    .join("\n");
}

export function currentHint(who: Player, map: Cell[][], combat: boolean): Hint | null {
  if (who.hints_on !== 1) return null;
  if (!firstWorld(who.world_id)) return null;
  const dismissed = new Set(json<string[]>(who.hints, []));
  const visible = visibleGlyphs(map);
  const ordered: Hint[] = [];
  const step = tutorialStep(who.world_id);
  const taken = tutorialTaken(who.world_id);
  if (who.mode === "talk") {
    if (taken === 4 || step === 4) {
      const shop = { id: "shop", text: t("hint.shop") };
      return dismissed.has(shop.id) ? null : shop;
    }
    return null;
  }
  if (who.opened && taken >= 1) {
    ordered.push({ id: "walk", text: t("hint.walk") });
    ordered.push({ id: "map", text: mapIntro(visible) });
  }
  if (map.some((row) => row.some((cell) => cell.kind === "quest"))) {
    ordered.push({
      id: "quest",
      text: t("hint.quest"),
    });
  }
  if (combat || taken === 2 || step === 2) {
    ordered.push({ id: "fight", text: fightHint(who) });
  }
  if (taken === 3 || step === 3) {
    ordered.push({ id: "rest", text: restHint(who) });
  }
  if (taken === 4 || step === 4) {
    ordered.push({ id: "shop", text: t("hint.shop") });
  }
  if (leftStart(who) || taken >= 6 || step >= 6) {
    ordered.push({ id: "cross", text: t("hint.cross") });
  }
  for (const ch of visible) {
    if (FIRST_MAP.has(ch)) continue;
    const key = GLYPH[ch];
    if (key) ordered.push({ id: `glyph:${ch}`, text: t(key) });
  }
  return ordered.find((hint) => !dismissed.has(hint.id)) ?? null;
}

export function withDismissed(who: Player, id: string): string {
  const dismissed = json<string[]>(who.hints, []);
  if (id && !dismissed.includes(id)) dismissed.push(id);
  return JSON.stringify(dismissed);
}

function firstWorld(worldId: string | null): boolean {
  if (!worldId) return false;
  const row = get<{ parent_note: string }>("SELECT parent_note FROM worlds WHERE id = ?", worldId);
  return !row?.parent_note;
}

function leftStart(who: Player): boolean {
  const start = startSpot(who.world_id ?? "");
  if (!start) return false;
  return who.rx !== start.x || who.ry !== start.y;
}

function tutorialStep(worldId: string | null): number {
  if (!worldId) return 0;
  const current = get<{ chain_step: number; status: string }>(
    "SELECT chain_step, status FROM quests WHERE world_id = ? AND chain_kind = 'main' AND status IN ('offered', 'active') ORDER BY chain_step LIMIT 1",
    worldId,
  );
  if (current) return current.chain_step;
  return get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM quests WHERE world_id = ? AND chain_kind = 'main' AND status = 'done'",
    worldId,
  )?.n ?? 0;
}

function tutorialTaken(worldId: string | null): number {
  if (!worldId) return 0;
  const active = get<{ chain_step: number }>(
    "SELECT chain_step FROM quests WHERE world_id = ? AND chain_kind = 'main' AND status = 'active' ORDER BY chain_step LIMIT 1",
    worldId,
  );
  if (active) return active.chain_step;
  return get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM quests WHERE world_id = ? AND chain_kind = 'main' AND status = 'done'",
    worldId,
  )?.n ?? 0;
}

function fightHint(who: Player): string {
  const bits = [t("hint.fightLead")];
  if (who.skill_a_name) bits.push(`${shown("player", 1, "skill_a_name")}: ${skillLine(who.skill_a_effect, who.skill_a_cost)}`);
  if (who.skill_b_name) bits.push(`${shown("player", 1, "skill_b_name")}: ${skillLine(who.skill_b_effect, who.skill_b_cost)}`);
  if (who.charge_name) bits.push(`${shown("player", 1, "charge_name")}: ${t("hint.charge", { hint: effectHint("charge"), n: CHARGE_GAIN })}`);
  bits.push(t("hint.fightHover"));
  return bits.join(" ");
}

function skillLine(effect: string, cost: number): string {
  if (!isEffect(effect)) return t("act.thisMove");
  return t("hint.skill", { hint: effectHint(effect), n: cost });
}

function restHint(who: Player): string {
  const spring = get<{ id: string; name: string }>(
    `SELECT props.id AS id, props.name AS name FROM props
     JOIN regions ON regions.id = props.region_id
     WHERE regions.world_id = ? AND regions.x = ? AND regions.y = ? AND props.heals = 1
     LIMIT 1`,
    who.world_id,
    who.rx,
    who.ry,
  );
  const named = spring?.name ? t("hint.restNamed", { name: shown("props", spring.id) }) : t("hint.restPlain");
  return `${named}${t("hint.restTail")}`;
}

function visibleGlyphs(map: Cell[][]): Set<string> {
  const seen = new Set<string>();
  for (const row of map) for (const cell of row) if (cell.ch) seen.add(cell.ch);
  return seen;
}

function mapIntro(visible: Set<string>): string {
  const bits: string[] = [];
  if (visible.has("*")) bits.push(t("hint.mapYou"));
  bits.push(t("hint.mapAtlas"));
  if (visible.has("-")) bits.push(t("hint.mapTown"));
  if (visible.has('"')) bits.push(t("hint.mapVillage"));
  if (visible.has("~")) bits.push(t("hint.mapWild"));
  if (visible.has("+")) bits.push(t("hint.mapBlock"));
  if (visible.has("p")) bits.push(t("hint.mapNpc"));
  if (visible.has("$")) bits.push(t("hint.mapShop"));
  const shownBits = bits.length ? bits.join(", ") : t("hint.mapFallback");
  return `${t("hint.mapLead")}${shownBits}${t("hint.mapTail")}`;
}

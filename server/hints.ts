import { get } from "./db.ts";
import { startSpot } from "./chain.ts";
import { CHARGE_GAIN, effectHint, isEffect } from "./moves.ts";
import { json, type Player } from "./util.ts";

type Cell = { ch: string; kind: string };

export type Hint = { id: string; text: string };

const GLYPH: Record<string, string> = {
  "*": "这是你。",
  "-": "这是城里的路。",
  '"': "这是村里的路。",
  "~": "这是野地。",
  "+": "这是过不去的。",
  $: "这是商人。",
  p: "这是人。",
  "%": "这是能用的东西。",
  w: "这是会挡路的怪物。",
  W: "这是这一带最难对付的。",
  "<": "这是世界西边，走出去会到另一处。",
  ">": "这是世界东边，走出去会到另一处。",
  "^": "这是世界北边，走出去会到另一处。",
  v: "这是世界南边，走出去会到另一处。",
  "·": "这是还没看见的。",
};

const FIRST_MAP = new Set(["*", "-", '"', "~", "+", "p", "$"]);

export function glyphTable(): Array<[string, string]> {
  return [
    ["*", "你。小地图和舆图上都是这个"],
    ["-", "城里的路"],
    ['"', "村里的路"],
    ["~", "野地"],
    ["+", "过不去"],
    ["$", "商人"],
    ["p", "人"],
    ["%", "能用的东西"],
    ["w", "会挡路的怪物"],
    ["W", "这一带最难对付的"],
    ["<", "世界西边，走出去会到另一处"],
    [">", "世界东边"],
    ["^", "世界北边"],
    ["v", "世界南边"],
    ["·", "还没看见"],
    ["任务色", "字还是原来那个，颜色换成任务色并加粗，表示这里有事可接、可交或要去办"],
  ];
}

export function glyphLegendText(): string {
  return glyphTable()
    .map(([ch, name]) => `${ch}　${name}`)
    .join("\n");
}

export function currentHint(who: Player, map: Cell[][], combat: boolean): Hint | null {
  if (who.hints_on !== 1) return null;
  if (!firstWorld(who.world_id)) return null;
  if (who.mode === "talk") return null;
  const dismissed = new Set(json<string[]>(who.hints, []));
  const visible = visibleGlyphs(map);
  const ordered: Hint[] = [];
  const step = tutorialStep(who.world_id);
  const taken = tutorialTaken(who.world_id);
  if (who.opened && taken >= 1) {
    ordered.push({ id: "walk", text: "p 是人。走路用 W A S D。走上一个人就能说话。从那一格走出去就离开对话。" });
    ordered.push({ id: "map", text: mapIntro(visible) });
  }
  if (map.some((row) => row.some((cell) => cell.kind === "quest"))) {
    ordered.push({
      id: "quest",
      text: "任务色的字表示这里有事。任务页一条一个框，先写对方原话。已完成的默认藏着。探访要到当地找人交差。",
    });
  }
  if (combat || taken === 2 || step === 2) {
    ordered.push({ id: "fight", text: fightHint(who) });
  }
  if (taken === 3 || step === 3) {
    ordered.push({ id: "rest", text: restHint(who) });
  }
  if (taken === 4 || step === 4) {
    ordered.push({ id: "shop", text: "$ 是商人。对话里点「买某某」就能买。买到指定的东西再交给该收的人。" });
  }
  if (leftStart(who) || taken >= 6 || step >= 6) {
    ordered.push({ id: "cross", text: "走出这一格的边，会进旁边那一格。舆图能看整片大地图，* 是你。已经铺过的会写走进哪里；还没铺的会先铺这一格。" });
  }
  for (const ch of visible) {
    if (FIRST_MAP.has(ch)) continue;
    const line = GLYPH[ch];
    if (line) ordered.push({ id: `glyph:${ch}`, text: line });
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
  const bits = ["w 是会挡路的怪物。普通攻击不耗蓝。"];
  if (who.skill_a_name) bits.push(`${who.skill_a_name}：${skillLine(who.skill_a_effect, who.skill_a_cost)}`);
  if (who.skill_b_name) bits.push(`${who.skill_b_name}：${skillLine(who.skill_b_effect, who.skill_b_cost)}`);
  if (who.charge_name) bits.push(`${who.charge_name}：${effectHint("charge")}，补 ${CHARGE_GAIN} 点蓝。`);
  bits.push("把鼠标放在招式上，也能看到这一下做什么。");
  return bits.join("");
}

function skillLine(effect: string, cost: number): string {
  if (!isEffect(effect)) return "这一招。";
  return `${effectHint(effect)}，耗蓝 ${cost}。`;
}

function restHint(who: Player): string {
  const spring = get<{ name: string }>(
    `SELECT props.name AS name FROM props
     JOIN regions ON regions.id = props.region_id
     WHERE regions.world_id = ? AND regions.x = ? AND regions.y = ? AND props.heals = 1
     LIMIT 1`,
    who.world_id,
    who.rx,
    who.ry,
  );
  const named = spring?.name ? `这个世界回血的是${spring.name}，地图上是 %。` : "% 里能回血的那一个。";
  return `${named}走上去就能把体力补满。补完再回去交差。`;
}

function visibleGlyphs(map: Cell[][]): Set<string> {
  const seen = new Set<string>();
  for (const row of map) for (const cell of row) if (cell.ch) seen.add(cell.ch);
  return seen;
}

function mapIntro(visible: Set<string>): string {
  const bits: string[] = [];
  if (visible.has("*")) bits.push("* 是你");
  bits.push("舆图上 * 也是你");
  if (visible.has("-")) bits.push("- 是城里的路");
  if (visible.has('"')) bits.push('" 是村里的路');
  if (visible.has("~")) bits.push("~ 是野地");
  if (visible.has("+")) bits.push("+ 是过不去");
  if (visible.has("p")) bits.push("p 是人");
  if (visible.has("$")) bits.push("$ 是商人");
  const shown = bits.length ? bits.join("，") : "格子上的字就是这一地是什么";
  return `地图是一字一地。${shown}。任务色表示有事。其余符号在帮助和图例里有全表。`;
}

import { databaseError, databaseFile } from "./db.ts";
import { all, get } from "./db.ts";
import { readConfig } from "./config.ts";
import { currentLang, t } from "./i18n.ts";
import { parseGrid } from "./mapgen.ts";
import { effectiveMaxMp, hasItem, player, priceOf, recentLog, worldScaled, wornSkill, type Player } from "./util.ts";
import { defaultPalette, paletteFromJson, type Palette } from "./palette.ts";
import { currentPlayNote } from "./note.ts";
import { liveBrief, nextHint, questCanTurn, questReady, questSay, questStatusLabel, spineBrief, type QuestRow } from "./quest.ts";
import { bindVisitReceivers, rimState } from "./chain.ts";
import { currentHint, glyphTable, type Hint } from "./hints.ts";
import { takeArrive } from "./note.ts";
import { llmReady } from "./llm.ts";
import { CHARGE_GAIN, effectHint, isEffect } from "./moves.ts";
import { shown } from "./shown.ts";
import type { Lang } from "./lang.ts";

export type Cell = { ch: string; kind: string; note: string };
export type Action = { id: string; label: string; hint: string; rare?: boolean };
export type View = {
  screen: "title" | "play" | "error";
  lang: Lang;
  error: string;
  note: string;
  world: string;
  region: string;
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  lean: string;
  gold: number;
  steps: number;
  saved: boolean;
  log: string[];
  map: Cell[][];
  atlas: Array<{ x: number; y: number; ch: string; name: string; sighting: string; here: boolean; seen: boolean; generated: boolean; quest: boolean; note: string }>;
  atlasRim: { n: boolean; s: boolean; e: boolean; w: boolean; notes: { N: string; S: string; E: string; W: string } };
  bag: Array<{ id: string; name: string; kind: string; qty: number; worn: boolean; slot: string; durability: number; affixName: string }>;
  worn: { hand: string; body: string; wear: string };
  canWear: boolean;
  quests: Array<{ id: string; line: string; status: string; brief: string; say: string; spine: boolean; hereWorld: boolean; done: boolean }>;
  goal: string;
  next: string;
  hint: Hint | null;
  arrive: string;
  glyphs: Array<[string, string]>;
  canAsk: boolean;
  talk: { name: string; shop: Array<{ id: string; name: string; price: number; rare?: boolean }>; memories: Array<{ id: string; text: string }> } | null;
  combat: { name: string; hp: number; max: number; mp: number; maxMp: number } | null;
  actions: Action[];
  settings: { lang: Lang; baseUrl: string; model: string; hasKey: boolean; saveFile: string };
  palette: Palette;
};

type Quest = QuestRow;

export function buildView(): View {
  const settings = settingsOf();
  const empty = blank(settings);
  if (databaseError()) return { ...empty, screen: "error", error: databaseError() };
  const who = player();
  if (!who?.world_id) return empty;
  bindVisitReceivers();
  const region = get<{ id: string; name: string; x: number; y: number; biome: string; tiles: string; mask: string; local_w: number; local_h: number }>(
    "SELECT id, name, x, y, biome, tiles, mask, local_w, local_h FROM regions WHERE world_id = ? AND x = ? AND y = ?",
    who.world_id,
    who.rx,
    who.ry,
  );
  const world = get<{ name: string; width: number; height: number; palette_json: string }>(
    "SELECT name, width, height, palette_json FROM worlds WHERE id = ?",
    who.world_id,
  );
  if (!region || !world) return empty;
  const focus = who.focus_id;
  const scaled = worldScaled(who.world_id);
  const quests = all<Quest>("SELECT * FROM quests");
  const talk = who.mode === "talk" && focus ? talkOf(focus, scaled) : null;
  const combat = who.mode === "combat" && focus ? combatOf(focus) : null;
  const rows = all<{ id: string; name: string; kind: string; qty: number; durability: number; affix_name: string }>(
    "SELECT items.id AS id, items.name AS name, items.kind AS kind, inventory.qty AS qty, items.durability AS durability, items.affix_name AS affix_name FROM inventory JOIN items ON items.id = inventory.item_id",
  );
  const map = drawMap(who.world_id, region, world, who.x, who.y, who.steps, quests);
  return {
    screen: "play",
    lang: currentLang(),
    error: "",
    note: currentPlayNote(),
    world: shown("worlds", who.world_id),
    region: shown("regions", region.id),
    hp: who.hp,
    maxHp: who.max_hp,
    mp: who.mode === "combat" && scaled ? who.mp : 0,
    maxMp: who.mode === "combat" && scaled ? effectiveMaxMp(who) : 0,
    lean: "",
    gold: who.gold,
    steps: who.steps,
    saved: who.steps > 0 && who.saved_step === who.steps,
    log: recentLog(),
    map,
    atlas: drawAtlas(who.world_id, who.rx, who.ry, quests),
    atlasRim: rimState(who.world_id),
    bag: rows.map((item) => ({
      ...item,
      name: shown("items", item.id),
      worn: item.id === who.worn_weapon || item.id === who.worn_armor || item.id === who.worn_trinket,
      slot: item.kind === "weapon" ? "hand" : item.kind === "armor" ? "body" : item.kind === "trinket" ? "wear" : "",
      durability: item.durability,
      affixName: shown("items", item.id, "affix_name"),
    })),
    worn: {
      hand: gearName(who.worn_weapon),
      body: gearName(who.worn_armor),
      wear: gearName(who.worn_trinket),
    },
    canWear: scaled && who.mode !== "combat",
    quests: quests
      .filter((quest) => quest.status !== "failed")
      .map((quest) => ({
        id: quest.id,
        status: questStatusLabel(quest),
        brief: liveBrief(quest) || quest.brief || quest.phrase || quest.target_name,
        say: questSay(quest),
        spine: quest.chain_kind === "main" || (quest.template === "boss" && !quest.chain_id),
        hereWorld: !quest.world_id || quest.world_id === who.world_id,
        done: quest.status === "done",
        line: `${questStatusLabel(quest)} ${liveBrief(quest) || quest.phrase || quest.target_name}`,
      })),
    goal: spineBrief(who.world_id, quests),
    next: nextHint(quests),
    hint: currentHint(who, map, Boolean(combat)),
    arrive: takeArrive(),
    glyphs: glyphTable(),
    canAsk: llmReady(),
    talk,
    combat,
    actions: actionsOf(who, scaled, focus, talk, combat, quests),
    settings,
    palette: paletteFromJson(world.palette_json),
  };
}

function blank(settings: View["settings"]): View {
  return {
    screen: "title",
    lang: currentLang(),
    error: "",
    note: currentPlayNote(),
    world: "",
    region: "",
    hp: 0,
    maxHp: 0,
    mp: 0,
    maxMp: 0,
    lean: "",
    gold: 0,
    steps: 0,
    saved: false,
    log: recentLog(),
    map: [],
    atlas: [],
    atlasRim: { n: false, s: false, e: false, w: false, notes: { N: "", S: "", E: "", W: "" } },
    bag: [],
    worn: { hand: "", body: "", wear: "" },
    canWear: false,
    quests: [],
    goal: "",
    next: "",
    hint: null,
    arrive: "",
    glyphs: glyphTable(),
    canAsk: llmReady(),
    talk: null,
    combat: null,
    actions: [],
    settings,
    palette: defaultPalette(),
  };
}

function settingsOf(): View["settings"] {
  const config = readConfig();
  return { lang: currentLang(), baseUrl: config.llm.baseUrl, model: config.llm.model, hasKey: Boolean(config.llm.apiKey), saveFile: databaseFile() };
}

function drawMap(
  worldId: string,
  region: { id: string; x: number; y: number; tiles: string; mask: string; local_w: number; local_h: number },
  world: { width: number; height: number },
  px: number,
  py: number,
  steps: number,
  quests: Quest[],
): Cell[][] {
  const tiles = parseGrid(region.tiles);
  const mask = region.mask ? parseGrid(region.mask) : [];
  const npcs = all<{ id: string; x: number; y: number; shop: number; name: string }>("SELECT id, x, y, shop, name FROM npcs WHERE region_id = ?", region.id);
  const props = all<{
    x: number;
    y: number;
    fact: string;
    layer: string;
    key_item_id: string | null;
    item_id: string | null;
    heals: number;
    is_loot: number;
    loot_taken: number;
    loot_item_id: string | null;
  }>(
    "SELECT x, y, fact, layer, key_item_id, item_id, heals, is_loot, loot_taken, loot_item_id FROM props WHERE region_id = ?",
    region.id,
  );
  const mobs = all<{ x: number; y: number; hp: number; boss: number; dead_until_step: number | null }>(
    "SELECT x, y, hp, boss, dead_until_step FROM monsters WHERE region_id = ?",
    region.id,
  );
  return tiles.map((row, y) =>
    [...row].map((tile, x) => {
      const known = mask[y]?.[x] === "1" || (x === px && y === py);
      if (!known) return { ch: "·", kind: "fog", note: t("map.fog") };
      if (x === px && y === py) return { ch: "*", kind: "you", note: t("map.you") };
      const npc = npcs.find((row) => row.x === x && row.y === y);
      if (npc) return npcGlyph(npc, quests);
      const prop = props.find((row) => row.x === x && row.y === y && propShown(row));
      if (prop) return { ch: "%", kind: "prop", note: t("map.prop") };
      const mob = mobs.find((row) => row.x === x && row.y === y && row.hp > 0 && (row.dead_until_step == null || row.dead_until_step > steps));
      if (mob) return mobGlyph(mob, region.id, quests);
      const exit = edgeGlyph(region.x, region.y, x, y, tiles[0]?.length ?? 0, tiles.length, world.width, world.height);
      if (exit && tile !== "+") {
        const rim = rimState(worldId);
        const edge = exit === "<" ? "W" : exit === ">" ? "E" : exit === "^" ? "N" : "S";
        const hot = edge === "N" ? rim.n : edge === "S" ? rim.s : edge === "E" ? rim.e : rim.w;
        return { ch: exit, kind: hot ? "quest" : "exit", note: hot ? rim.notes[edge] : beyond(worldId, exit) };
      }
      return { ch: tile, kind: tile === "+" ? "block" : "floor", note: tile === "+" ? t("map.block") : t("map.road") };
    }),
  );
}

function edgeGlyph(rx: number, ry: number, x: number, y: number, w: number, h: number, worldW: number, worldH: number): string {
  if (rx === 0 && x === 0) return "<";
  if (rx === worldW - 1 && x === w - 1) return ">";
  if (ry === 0 && y === 0) return "^";
  if (ry === worldH - 1 && y === h - 1) return "v";
  return "";
}

function beyond(worldId: string, glyph: string): string {
  const edge = glyph === "<" ? "W" : glyph === ">" ? "E" : glyph === "^" ? "N" : "S";
  const seam = get<{ a_world: string; a_edge: string; b_world: string; b_edge: string }>(
    "SELECT a_world, a_edge, b_world, b_edge FROM seams WHERE (a_world = ? AND a_edge = ?) OR (b_world = ? AND b_edge = ?)",
    worldId,
    edge,
    worldId,
    edge,
  );
  if (!seam) return t("map.beyond");
  const otherId = seam.a_world === worldId && seam.a_edge === edge ? seam.b_world : seam.a_world;
  const other = get<{ name: string; sighting: string }>("SELECT name, sighting FROM worlds WHERE id = ?", otherId);
  if (!other?.name) return t("map.beyond");
  const name = shown("worlds", otherId);
  return other.sighting ? `${name}. ${other.sighting}` : name;
}

function npcGlyph(npc: { id: string; shop: number; name: string }, quests: Quest[]): Cell {
  const turn = quests.some((quest) => questReady(quest, npc.id));
  const offer = quests.some((quest) => quest.status === "offered" && quest.giver_id === npc.id);
  const underway = quests.some((quest) => quest.status === "active" && quest.giver_id === npc.id && !questCanTurn(quest));
  const ch = npc.shop ? "$" : "p";
  const who = npc.shop ? t("map.merchant") : t("map.person");
  const name = shown("npcs", npc.id);
  if (turn) return { ch, kind: "quest", note: t("map.turnin", { name, who }) };
  if (offer) return { ch, kind: "quest", note: t("map.offer", { name, who }) };
  if (underway) return { ch, kind: "quest", note: t("map.underway", { name, who }) };
  return { ch, kind: npc.shop ? "shop" : "npc", note: t("map.npc", { name, who }) };
}

function mobGlyph(mob: { boss: number }, regionId: string, quests: Quest[]): Cell {
  const ch = mob.boss ? "W" : "w";
  const who = mob.boss ? t("map.boss") : t("map.mob");
  const marked = quests.some((quest) => {
    if (quest.status !== "active" || quest.count_have >= quest.count_need) return false;
    if (quest.target_ref !== regionId) return false;
    if (mob.boss) return quest.template === "boss";
    return quest.template === "kill";
  });
  if (marked) return { ch, kind: "quest", note: t("map.marked", { who }) };
  return { ch, kind: mob.boss ? "boss" : "mob", note: who };
}

function propShown(prop: {
  fact: string;
  layer: string;
  key_item_id: string | null;
  item_id: string | null;
  heals: number;
  is_loot: number;
  loot_taken: number;
  loot_item_id: string | null;
}): boolean {
  if (prop.is_loot && prop.loot_taken) return false;
  if (prop.heals) return true;
  if (prop.is_loot && prop.loot_item_id) return true;
  if (prop.layer === "locked" || prop.key_item_id) return true;
  if (prop.item_id) return true;
  const fact = (prop.fact || "").trim();
  return Boolean(fact && fact !== "没什么特别的。" && fact !== "没什么特别的" && fact !== "Nothing special." && fact !== "Nothing special");
}

function drawAtlas(worldId: string, rx: number, ry: number, quests: Quest[]): View["atlas"] {
  return all<{ id: string; x: number; y: number; biome: string; name: string; sighting: string; generated: number }>(
    "SELECT id, x, y, biome, name, sighting, generated FROM regions WHERE world_id = ? ORDER BY y, x",
    worldId,
  ).map((cell) => {
    const quest = atlasQuest(cell.id, quests);
    const here = cell.x === rx && cell.y === ry;
    const ch = here ? "*" : cell.biome === "town" ? "0" : cell.biome === "village" ? '"' : "~";
    const visible = Boolean(cell.name) && (here || Boolean(cell.sighting) || cell.generated === 1);
    const shownName = visible ? shown("regions", cell.id) : cell.name;
    const place = shownName || t("atlas.unnamed");
    const sight = here && !cell.sighting ? t("atlas.hereNow") : cell.sighting || t("atlas.unseen");
    return {
      x: cell.x,
      y: cell.y,
      ch,
      name: shownName,
      sighting: cell.sighting,
      here: cell.x === rx && cell.y === ry,
      seen: Boolean(cell.sighting) || (cell.x === rx && cell.y === ry),
      generated: cell.generated === 1,
      quest,
      note: quest ? `${place}. ${sight} ${t("atlas.quest")}` : `${place}. ${sight}`,
    };
  });
}

function atlasQuest(regionId: string, quests: Quest[]): boolean {
  return quests.some((quest) => {
    if (quest.status !== "offered" && quest.status !== "active") return false;
    if (quest.template === "visit") {
      return quest.target_ref === regionId || npcRegion(quest.turnin_id ?? "") === regionId || npcRegion(quest.giver_id) === regionId;
    }
    if (quest.template === "kill" || quest.template === "boss") return quest.target_ref === regionId;
    if (quest.template === "talk") return npcRegion(quest.target_ref) === regionId || npcRegion(quest.giver_id) === regionId;
    if (quest.template === "deliver") {
      const receiver = quest.target_ref.split("|")[1] ?? "";
      return npcRegion(receiver) === regionId || npcRegion(quest.giver_id) === regionId;
    }
    if (quest.template === "rest") return quest.target_ref === regionId || npcRegion(quest.giver_id) === regionId;
    return npcRegion(quest.giver_id) === regionId;
  });
}

function npcRegion(id: string): string {
  if (!id) return "";
  return get<{ region_id: string }>("SELECT region_id FROM npcs WHERE id = ?", id)?.region_id ?? "";
}

function gearName(itemId: string): string {
  if (!itemId || !hasItem(itemId)) return "";
  const name = shown("items", itemId);
  if (!name) return "";
  const affix = shown("items", itemId, "affix_name");
  return affix ? `${name} (${affix})` : name;
}

function talkOf(id: string, scaled: boolean): View["talk"] {
  const npc = get<{ name: string; shop: number; stock: string }>("SELECT name, shop, stock FROM npcs WHERE id = ?", id);
  if (!npc) return null;
  let shop: Array<{ id: string; name: string; price: number; rare?: boolean }> = [];
  if (npc.shop) {
    try {
      const rows = JSON.parse(npc.stock) as Array<{ id?: string; name?: string; kind?: string; price?: number }>;
      shop = rows
        .filter((row) => row.id && row.name && row.kind && row.kind !== "key")
        .map((row) => {
          const note = get<{ note: string }>("SELECT note FROM items WHERE id = ?", row.id ?? "")?.note ?? "";
          return {
            id: row.id ?? "",
            name: shown("items", row.id ?? "") || row.name || "",
            price: row.price && row.price > 0 ? row.price : priceOf(row.kind ?? "", scaled),
            rare: note === "rare-shop",
          };
        });
    } catch {
      shop = [];
    }
  }
  return { name: shown("npcs", id), shop, memories: [] };
}

export function snapshot(): unknown {
  return {
    player: player(),
    worlds: all("SELECT id, name, width, height, sighting FROM worlds"),
    regions: all("SELECT world_id, x, y, biome, name, sighting, generated FROM regions"),
    quests: all("SELECT status, template, phrase, say, brief, target_name FROM quests"),
    seams: all("SELECT a_world, a_edge, b_world, b_edge FROM seams"),
  };
}

function combatOf(id: string): View["combat"] {
  const mob = get<{ name: string; hp: number; max_hp: number; mp: number; max_mp: number }>(
    "SELECT name, hp, max_hp, mp, max_mp FROM monsters WHERE id = ?",
    id,
  );
  return mob ? { name: shown("monsters", id), hp: mob.hp, max: mob.max_hp, mp: mob.mp, maxMp: mob.max_mp } : null;
}

function actionsOf(who: Player, scaled: boolean, focus: string | null, talk: View["talk"], combat: View["combat"], quests: Quest[]): Action[] {
  const actions: Action[] = [];
  if (who.mode === "combat" && combat) {
    actions.push({ id: "attack", label: t("act.attack"), hint: t("act.attackHint") });
    if (scaled && who.skill_a_name) actions.push({ id: "skill:a", label: shown("player", 1, "skill_a_name"), hint: skillHint(who.skill_a_effect, who.skill_a_cost) });
    if (scaled && who.skill_b_name) actions.push({ id: "skill:b", label: shown("player", 1, "skill_b_name"), hint: skillHint(who.skill_b_effect, who.skill_b_cost) });
    const extra = scaled ? wornSkill(who) : undefined;
    if (extra) actions.push({ id: "skill:x", label: extra.name, hint: skillHint(extra.effect, extra.cost) });
    if (scaled && who.charge_name) actions.push({ id: "charge", label: shown("player", 1, "charge_name"), hint: t("act.chargeHint", { hint: effectHint("charge"), n: CHARGE_GAIN }) });
    if (hasFood()) actions.push({ id: "food", label: t("act.food"), hint: t("act.foodHint") });
    actions.push({ id: "flee", label: t("act.flee"), hint: t("act.fleeHint") });
    return actions;
  }
  if (who.mode === "talk" && focus) {
    for (const item of talk?.shop ?? []) {
      actions.push({
        id: `buy:${item.id}`,
        label: item.rare ? t("act.buyRare", { name: item.name, price: item.price }) : t("act.buy", { name: item.name, price: item.price }),
        hint: "",
        rare: Boolean(item.rare),
      });
    }
    const keeper = get<{ collector: number }>("SELECT collector FROM npcs WHERE id = ?", focus);
    if (keeper?.collector && who.world_id) {
      const token = get<{ id: string; name: string }>("SELECT id, name FROM items WHERE world_id = ? AND note = 'token' LIMIT 1", who.world_id);
      const rare = get<{ id: string; name: string }>("SELECT id, name FROM items WHERE world_id = ? AND note = 'rare-shop' LIMIT 1", who.world_id);
      if (token && rare) {
        actions.push({
          id: "exchange",
          label: t("act.exchange", {
            n: 100,
            item: shown("items", token.id) || token.name,
            rare: shown("items", rare.id) || rare.name,
          }),
          hint: "",
        });
      }
    }
    for (const quest of quests) {
      if (quest.status === "offered" && quest.giver_id === focus) {
        actions.push({ id: `accept:${quest.id}`, label: t("act.accept"), hint: questSay(quest) });
      }
      if (quest.allow_betray && (quest.status === "offered" || quest.status === "active") && quest.giver_id === focus) {
        actions.push({ id: `betray:${quest.id}`, label: t("act.betray"), hint: "" });
      }
      if (quest.status === "active" && questReady(quest, focus)) {
        actions.push({ id: `turnin:${quest.id}`, label: t("act.turnin"), hint: questSay(quest) });
      }
    }
    if (who.hp < who.max_hp && hasFood()) actions.push({ id: "food", label: t("act.food"), hint: t("act.foodHint") });
  }
  return actions;
}

function skillHint(effect: string, cost: number): string {
  if (!isEffect(effect)) return t("act.thisMove");
  return t("act.skillHint", { hint: effectHint(effect), n: cost });
}

function hasFood(): boolean {
  return Boolean(
    get("SELECT items.id FROM inventory JOIN items ON items.id = inventory.item_id WHERE items.kind = 'food' AND inventory.qty > 0 LIMIT 1"),
  );
}

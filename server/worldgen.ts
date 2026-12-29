import { skillText } from "./skills.ts";
import { currentLang, t } from "./i18n.ts";
import { shown } from "./shown.ts";
import { completeJson, completeJsonSoft } from "./llm.ts";
import { all, get, run } from "./db.ts";
import {
  blankMask,
  buildLocalMap,
  countsFor,
  floorChar,
  hashSeed,
  layBiomes,
  localSize,
  mulberry32,
  parseGrid,
  stringifyGrid,
  type Biome,
} from "./mapgen.ts";
import { draftReward, draftSay, liveBrief, type QuestRow } from "./quest.ts";
import { assignBossRoles, bindDestSteps, bindVisitReceivers, bossCountFor, firstWorldOf, planChains, rememberStart, startSpot } from "./chain.ts";
import { BOSS_STATS, effectCost, effectHint, isEffect, LARGE_KIND, NORMAL_KINDS, STARTER_NORMAL, offlineEffects, type Effect } from "./moves.ts";
import { fixedRated, packFrom, ratePack, type Rated } from "./tools/balance.ts";
import { journal, nid, player, quotePrice, shelfFloor, text, worldScaled, type Player } from "./util.ts";
import { nameBatch, nameGaps, type NameContext } from "./tools/name.ts";
import { inventBonds } from "./tools/bond.ts";
import { readRelations, relationsJson, type PersonaRelation } from "./persona.ts";
import { closeJob, openJob, setAtlas, setPalette, step } from "./progress.ts";
import { paletteFromJson, settlePalette, type Palette } from "./palette.ts";

const WHEN = new Set(["enemy_of", "has_item", "lock_open", "quest_done", "monster_dead"]);

type Cell = { x: number; y: number; biome: Biome };
type Brief = { name: string; tone: string; truths: string[]; taboos: string[]; width: number; height: number; palette: Palette };
type BondSide = { id: string; name: string; form: "person" | "pet" | "thing"; x: number; y: number; role: string };
type Bond = { bond: string; say: string; wronged: string; cares: boolean; mark: string; a: BondSide; b: BondSide };
type Tie = { id: string; name: string; bond: string; wronged: string; cares: boolean };
type Person = {
  id: string;
  name: string;
  role: string;
  voice: string;
  cares: string;
  never: string;
  publicLine: string;
  shop: boolean;
  form: "person" | "pet";
  link?: Tie;
  relations: PersonaRelation[];
  rules: Array<{ when: string; ref: string; effect: string; line: string }>;
  sex: string;
  age: string;
  look: string;
  mark: string;
};
type PropPlan = { name: string; reply: string; locked: boolean; keyItem: string; keyName: string; itemId: string };
type Mob = {
  name: string;
  hp: number;
  dmg: number;
  respawn: number;
  loot: string;
  verb: string;
  boss?: boolean;
  finalBoss?: boolean;
  goldMin: number;
  goldMax: number;
  maxMp: number;
  skillAName: string;
  skillAEffect: string;
  skillACost: number;
  skillBName: string;
  skillBEffect: string;
  skillBCost: number;
  chargeName: string;
  temperament: string;
  kindId: string;
};

type RegionRow = {
  id: string;
  world_id: string;
  x: number;
  y: number;
  biome: Biome;
  name: string;
  generated: number;
  boss_home: number;
  boss_role: string;
};

type WorldRow = {
  id: string;
  name: string;
  tone: string;
  truths: string;
  kin_json: string;
  pitch: string;
  guide_id: string;
  hero_name: string;
};

// 世界生成的顺序由代码排定。名字只经起名工具写入表，后面的步骤按编号去查。
// 少一步不能把世界标成可玩。
export async function createWorld(pitch: string, parentNote = ""): Promise<string> {
  openJob();
  let worldId = "";
  try {
    const brief = await step(t("gen.tone"), () => writeBrief(pitch, parentNote));
    brief.name = await step(t("gen.worldName"), async () => (await nameBatch(briefContext(pitch, brief), [{ kind: "world", hint: t("hint.world") }]))[0] ?? "");
    const heroName = parentNote
      ? ""
      : await step(t("gen.hero"), async () => (await nameBatch(briefContext(pitch, brief, [brief.name]), [{ kind: "person", hint: t("hint.hero") }]))[0] ?? "");
    const laid = await step(t("gen.map"), async () => {
      const id = nid();
      const rng = mulberry32(hashSeed(id));
      const grid = layBiomes(brief.width, brief.height, rng);
      if (!parentNote) ensureStartVillage(grid);
      const cells = flatten(grid);
      run(
        `INSERT INTO worlds (id, name, pitch, tone, truths, taboos, width, height, seed, ready, parent_note, scaled, palette_json, hero_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?)`,
        id,
        brief.name,
        pitch,
        brief.tone,
        JSON.stringify(brief.truths),
        JSON.stringify(brief.taboos),
        brief.width,
        brief.height,
        String(hashSeed(id)),
        parentNote,
        JSON.stringify(brief.palette),
        heroName.slice(0, 24),
      );
      for (const cell of cells) {
        run(
          "INSERT INTO regions (id, world_id, x, y, biome, name) VALUES (?, ?, ?, ?, ?, '')",
          nid(),
          id,
          cell.x,
          cell.y,
          cell.biome,
        );
      }
      planBossHomes(id, cells);
      assignBossRoles(id, rememberStart(id) ?? startSpot(id) ?? cells.filter((cell) => cell.biome === "town").sort(byCoord)[0] ?? cells[0] ?? { x: 0, y: 0, biome: "town" });
      setAtlas(cells);
      return { worldId: id, cells };
    });
    worldId = laid.worldId;
    const { cells } = laid;
    await step(t("gen.items"), async () => {
      await writeItems(worldId, brief, pitch);
      if (!parentNote) await writeTutorialItems(worldId, brief, pitch);
    });
    await step(t("gen.rare"), async () => {
      await mintRare(worldId, "shop");
    });
    await step(t("gen.skills"), () => writeKit(worldId, brief, pitch));
    await step(t("gen.quests"), async () => {
      await writeThreads(worldId, cells, parentNote, brief, pitch);
      await planChains(worldId, cells, brief, pitch, parentNote);
    });
    await step(t("gen.keys"), async () => {
      planKeys(worldId, cells);
    });
    run("UPDATE worlds SET ready = 1 WHERE id = ?", worldId);
    return worldId;
  } catch (error) {
    if (worldId) dropWorld(worldId);
    throw error;
  } finally {
    closeJob();
  }
}

/** 删掉半成品世界，开局或出境硬失败时退回用。 */
export function dropWorld(worldId: string): void {
  const regions = all<{ id: string }>("SELECT id FROM regions WHERE world_id = ?", worldId).map((row) => row.id);
  for (const regionId of regions) clearRegionRows(regionId);
  run("DELETE FROM chain_steps WHERE world_id = ?", worldId);
  run("DELETE FROM chains WHERE world_id = ?", worldId);
  run("DELETE FROM threads WHERE world_id = ?", worldId);
  run("DELETE FROM key_locks WHERE world_id = ?", worldId);
  run("DELETE FROM monster_kinds WHERE world_id = ?", worldId);
  run("DELETE FROM items WHERE world_id = ?", worldId);
  run("DELETE FROM deeds WHERE world_id = ?", worldId);
  run("DELETE FROM seams WHERE a_world = ? OR b_world = ?", worldId, worldId);
  run("DELETE FROM regions WHERE world_id = ?", worldId);
  run("DELETE FROM worlds WHERE id = ?", worldId);
  run("UPDATE player SET world_id = NULL, mode = 'explore', focus_id = NULL WHERE world_id = ?", worldId);
}

function clearRegionRows(regionId: string): void {
  const npcs = all<{ id: string }>("SELECT id FROM npcs WHERE region_id = ?", regionId).map((row) => row.id);
  for (const npcId of npcs) {
    run("DELETE FROM npc_memories WHERE npc_id = ?", npcId);
    run("DELETE FROM npc_rules WHERE npc_id = ?", npcId);
    run("DELETE FROM npc_links WHERE a = ? OR b = ?", npcId, npcId);
    run("DELETE FROM talk_lines WHERE npc_id = ?", npcId);
    run("DELETE FROM quests WHERE giver_id = ?", npcId);
    run("DELETE FROM heard WHERE npc_id = ?", npcId);
  }
  run("DELETE FROM region_events WHERE region_id = ?", regionId);
  run("DELETE FROM props WHERE region_id = ?", regionId);
  run("DELETE FROM monsters WHERE region_id = ?", regionId);
  run("DELETE FROM npcs WHERE region_id = ?", regionId);
}

function resetRegion(regionId: string): void {
  clearRegionRows(regionId);
  run(
    "UPDATE regions SET name = '', tiles = '', mask = '', local_w = 0, local_h = 0, generated = 0, sighting = '' WHERE id = ?",
    regionId,
  );
}

// 第一次走进这一格才铺小地图。地面和通路先由种子算，人、物件、怪物再分开写。
// 城镇不写怪物。预定的人和锁对不上时，forceReserved 再补一次。
export async function generateRegion(worldId: string, x: number, y: number): Promise<void> {
  const region = get<RegionRow>(
    "SELECT id, world_id, x, y, biome, name, generated, boss_home, boss_role FROM regions WHERE world_id = ? AND x = ? AND y = ?",
    worldId,
    x,
    y,
  );
  if (!region || region.generated) return;
  const world = get<WorldRow>("SELECT id, name, tone, truths, kin_json, pitch, guide_id, hero_name FROM worlds WHERE id = ?", worldId);
  if (!world) return;
  openJob();
  try {
    const stored = get<{ palette_json: string }>("SELECT palette_json FROM worlds WHERE id = ?", worldId);
    setPalette(paletteFromJson(stored?.palette_json));
    setAtlas(all<{ x: number; y: number; biome: string }>("SELECT x, y, biome FROM regions WHERE world_id = ? ORDER BY y, x", worldId));
    await ensureWorldReady(world);
    await step(t("gen.regionName"), () => nameRegion(world, region));
    const near = all<{ sighting: string }>(
      `SELECT sighting FROM regions
       WHERE world_id = ? AND sighting != '' AND abs(x - ?) + abs(y - ?) BETWEEN 1 AND 2`,
      worldId,
      x,
      y,
    );
    const rng = mulberry32(hashSeed(region.id));
    const size = localSize(region.biome, rng);
    const tiles = buildLocalMap(region.biome, size, rng);
    const spots = shuffle(sideSpots(tiles), rng);
    const raw = countsFor(region.biome, size * size);
    const cap = Math.max(1, Math.floor(spots.length * 0.45));
    const start = startSpot(worldId);
    const starter = Boolean(start && firstWorldOf(worldId) && start.x === x && start.y === y);
    const counts = {
      npcs: Math.min(Math.max(raw.npcs, starter ? 4 : 0), Math.max(cap, starter ? 4 : 1)),
      props: Math.min(raw.props, cap),
      monsters: region.biome === "town" ? 0 : Math.min(Math.max(raw.monsters, starter ? 1 : 0), Math.max(cap, starter ? 1 : 1)),
    };
    const people = await step(t("gen.people"), () => writePeople(world, region, counts.npcs, near.map((row) => row.sighting)));
    const props = await step(t("gen.props"), () => writeProps(world, region, counts.props));
    if (region.biome !== "town" || region.boss_home) {
      await step(t("gen.kinds"), () => ensureKindsFor(world));
    }
    const regular = region.biome === "town" ? [] : await step(t("gen.mobs"), () => writeMonsters(world, region, counts.monsters, starter));
    const bosses = region.boss_home ? await step(t("gen.boss"), () => writeBoss(world, region)) : [];
    await step(t("gen.lay"), async () => {
      layDown(world, region, tiles, spots, people, props, [...regular, ...bosses]);
      bindDestSteps(worldId, region);
      await forceReserved(world, region, tiles);
      bindVisitReceivers();
      if (region.boss_role === "final") await placeFinalLock(world, region, tiles);
      if (region.biome === "town") run("DELETE FROM monsters WHERE region_id = ? AND boss = 0", region.id);
      await ensureRest(world, region, tiles);
      await ensureCollector(world, region, tiles);
      await designateGuide(world, region, tiles);
      run(
        "UPDATE regions SET tiles = ?, mask = ?, local_w = ?, local_h = ?, generated = 1 WHERE id = ?",
        stringifyGrid(tiles),
        stringifyGrid(blankMask(size)),
        size,
        size,
        region.id,
      );
    });
  } catch (error) {
    resetRegion(region.id);
    throw error;
  } finally {
    closeJob();
  }
}

export async function placePlayer(worldId: string, who: Player | undefined): Promise<void> {
  const start = startSpot(worldId);
  const town = start
    ? get<{ id: string; x: number; y: number }>(
        "SELECT id, x, y FROM regions WHERE world_id = ? AND x = ? AND y = ?",
        worldId,
        start.x,
        start.y,
      )
    : undefined;
  if (!town) return;
  await generateRegion(worldId, town.x, town.y);
  const region = get<{ local_w: number; local_h: number }>(
    "SELECT local_w, local_h FROM regions WHERE id = ?",
    town.id,
  );
  if (!region) return;
  const beside = spawnBesideGuide(worldId, town.id, region.local_w, region.local_h);
  const x = beside[0];
  const y = beside[1];
  const hero = get<{ hero_name: string }>("SELECT hero_name FROM worlds WHERE id = ?", worldId)?.hero_name ?? "";
  const scaled = get<{ scaled: number }>("SELECT scaled FROM worlds WHERE id = ?", worldId)?.scaled === 1;
  const kit = get<{
    skill_a_name: string;
    skill_a_effect: string;
    skill_a_cost: number;
    skill_b_name: string;
    skill_b_effect: string;
    skill_b_cost: number;
    charge_name: string;
  }>(
    "SELECT skill_a_name, skill_a_effect, skill_a_cost, skill_b_name, skill_b_effect, skill_b_cost, charge_name FROM worlds WHERE id = ?",
    worldId,
  );
  if (who && !scaled) {
    run(
      "UPDATE player SET hp = max_hp, world_id = ?, rx = ?, ry = ?, x = ?, y = ?, mode = 'explore', focus_id = NULL, name = ?, hints = '[]', hints_on = 1, opened = 0 WHERE id = 1",
      worldId,
      town.x,
      town.y,
      x,
      y,
      hero,
    );
  } else if (who) {
    run(
      `UPDATE player SET hp = 100, max_hp = 100, mp = 100, max_mp = 100,
        skill_a_name = ?, skill_a_effect = ?, skill_a_cost = ?,
        skill_b_name = ?, skill_b_effect = ?, skill_b_cost = ?, charge_name = ?,
        world_id = ?, rx = ?, ry = ?, x = ?, y = ?, mode = 'explore', focus_id = NULL,
        name = ?, hints = '[]', hints_on = 1, opened = 0 WHERE id = 1`,
      kit?.skill_a_name ?? "",
      kit?.skill_a_effect ?? "",
      kit?.skill_a_cost ?? 0,
      kit?.skill_b_name ?? "",
      kit?.skill_b_effect ?? "",
      kit?.skill_b_cost ?? 0,
      kit?.charge_name ?? "",
      worldId,
      town.x,
      town.y,
      x,
      y,
      hero,
    );
  } else {
    run(
      `INSERT INTO player (id, hp, max_hp, gold, steps, world_id, rx, ry, x, y, mode, mp, max_mp,
        skill_a_name, skill_a_effect, skill_a_cost, skill_b_name, skill_b_effect, skill_b_cost, charge_name, name)
       VALUES (1, ?, ?, ?, 0, ?, ?, ?, ?, ?, 'explore', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      scaled ? 100 : 12,
      scaled ? 100 : 12,
      scaled ? 20 : 6,
      worldId,
      town.x,
      town.y,
      x,
      y,
      scaled ? 100 : 0,
      scaled ? 100 : 0,
      kit?.skill_a_name ?? "",
      kit?.skill_a_effect ?? "",
      kit?.skill_a_cost ?? 0,
      kit?.skill_b_name ?? "",
      kit?.skill_b_effect ?? "",
      kit?.skill_b_cost ?? 0,
      kit?.charge_name ?? "",
      hero,
    );
    const food = get<{ id: string }>("SELECT id FROM items WHERE world_id = ? AND kind = 'food' LIMIT 1", worldId);
    if (food) run("INSERT INTO inventory (item_id, qty) VALUES (?, 1)", food.id);
  }
  const parent = get<{ parent_note: string }>("SELECT parent_note FROM worlds WHERE id = ?", worldId)?.parent_note ?? "";
  if (parent) journal(await openArriveLine(worldId), player()?.steps ?? 0);
}

async function openArriveLine(worldId: string): Promise<string> {
  const fallback = t("arrive.new");
  const row = get<{ name: string; pitch: string; tone: string }>(
    "SELECT name, pitch, tone FROM worlds WHERE id = ?",
    worldId,
  );
  const town = get<{ name: string }>(
    "SELECT name FROM regions WHERE world_id = ? AND biome = 'town' ORDER BY y, x LIMIT 1",
    worldId,
  );
  const data = await completeJsonSoft(
    currentLang() === "en"
      ? "Write one short narrator line that the player has just stood at the start of this land and can still walk outward. Fit the tone. Do not give items or invent names. Existing place names may be reused. Write in English. Return only JSON: {\"line\":\"\"}."
      : "用旁白写一句短话，说明玩家刚站在这片地方的起点、还能往外走。要贴合调子。不要发东西，不要新编人名。可以沿用已有地名。只返回 JSON：{\"line\":\"\"}。",
    currentLang() === "en"
      ? `World: ${row?.name || ""}\nOpening: ${row?.pitch || ""}\nTone: ${row?.tone || ""}\nStarting town: ${town?.name || ""}\nDraft: ${fallback}`
      : `世界：${row?.name || ""}\n开局话：${row?.pitch || ""}\n调子：${row?.tone || ""}\n起点城镇：${town?.name || ""}\n底稿：${fallback}`,
  );
  const line = data && typeof data === "object" ? text((data as { line?: unknown }).line, "") : "";
  if (!line || /给你|获得|新任务|任务完成|give you|quest complete/i.test(line)) return fallback;
  return line.slice(0, 80);
}

async function writeBrief(pitch: string, parentNote: string): Promise<Brief> {
  const fallback: Brief = {
    name: "",
    tone: pitch.trim() || t("tone.default"),
    truths: [t("truth.roads"), t("truth.towns"), t("truth.keys")],
    taboos: [t("taboo.give"), t("taboo.done")],
    width: 10,
    height: 8,
    palette: settlePalette(null),
  };
  const data = await completeJson(
    currentLang() === "en"
      ? "Write a world brief from the player's lines. Return only JSON: tone, truths (string array), taboos (string array), width, height, colors. Width and height are 8 to 24. colors needs paper, ink, muted, quest, shop, foe as #rrggbb. Paper is the page, ink is body text, muted is roads and fog, quest marks business, shop marks merchants, foe marks monsters. Colors follow the tone; ink and paper must clearly differ, and quest, shop, and foe must differ from ink and from each other. Do not invent place or person names, and do not write coordinates. Write tone, truths, and taboos in English."
      : "根据玩家的一段话写世界简介。只返回 JSON：tone, truths(字符串数组), taboos(字符串数组), width, height, colors。宽高在 8 到 24。colors 里只要 paper、ink、muted、quest、shop、foe 六个 #rrggbb。纸是页面底色，墨是正文，淡色给路和雾，事给有任务的字，铺给商人，敌给怪物。颜色跟着这段话的调子，墨和纸必须明显分开，任务色、商人色、怪物色也要和墨色以及彼此分开。不要起地名或人名，不要写坐标。",
    `${pitch}\n${parentNote}`,
  );
  if (!data || typeof data !== "object") {
    setPalette(fallback.palette);
    return fallback;
  }
  const row = data as Partial<Brief> & { colors?: unknown };
  const brief: Brief = {
    name: "",
    tone: text(row.tone, fallback.tone).slice(0, 200),
    truths: stringList(row.truths, fallback.truths).slice(0, 6),
    taboos: stringList(row.taboos, fallback.taboos).slice(0, 6),
    width: clampInt(row.width, 8, 24, fallback.width),
    height: clampInt(row.height, 8, 24, fallback.height),
    palette: settlePalette(row.colors),
  };
  setPalette(brief.palette);
  return brief;
}

async function nameRegion(world: WorldRow, region: RegionRow): Promise<void> {
  if (region.name) return;
  const names = await nameBatch(worldContext(world, [world.name]), [{ kind: "region", hint: region.biome }]);
  region.name = (names[0] || "").slice(0, 32);
  run("UPDATE regions SET name = ? WHERE id = ?", region.name, region.id);
}

async function nameSome(worldId: string, cells: Cell[], brief: Brief, pitch: string): Promise<void> {
  const used = [brief.name];
  const pending: Cell[] = [];
  const seen = new Set<string>();
  for (const cell of cells) {
    const key = `${cell.x},${cell.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const row = get<{ name: string }>("SELECT name FROM regions WHERE world_id = ? AND x = ? AND y = ?", worldId, cell.x, cell.y);
    if (row?.name) used.push(row.name);
    else pending.push(cell);
  }
  if (!pending.length) return;
  const names = await nameBatch(
    briefContext(pitch, brief, used),
    pending.map((cell) => ({ kind: "region" as const, hint: cell.biome })),
  );
  pending.forEach((cell, offset) => {
    const name = (names[offset] || "").slice(0, 32);
    run("UPDATE regions SET name = ? WHERE world_id = ? AND x = ? AND y = ?", name, worldId, cell.x, cell.y);
  });
}

async function writeItems(worldId: string, brief: Brief, pitch: string): Promise<void> {
  const pack = await ratePack(fixedRated(hashSeed(worldId)), pitch, brief.tone);
  run("UPDATE worlds SET balance_json = ? WHERE id = ?", JSON.stringify(pack), worldId);
  // 这里只给种类，名字交给起名工具。大约十来件，够商店、钥匙和任务用。
  const slots = [
    { kind: "key", hint: t("hint.key") },
    { kind: "key", hint: t("hint.key2") },
    { kind: "key", hint: t("hint.keyFinal") },
    { kind: "weapon", hint: t("hint.weapon") },
    { kind: "weapon", hint: t("hint.weapon2") },
    { kind: "food", hint: t("hint.food") },
    { kind: "food", hint: t("hint.food2") },
    { kind: "token", hint: t("hint.token") },
    { kind: "trade", hint: t("hint.trade") },
    { kind: "trade", hint: t("hint.trade") },
    { kind: "trade", hint: t("hint.trade") },
    { kind: "trade", hint: t("hint.trade") },
    { kind: "armor", hint: t("hint.armor") },
    { kind: "trinket", hint: t("hint.trinket") },
  ];
  const names = await nameBatch(
    briefContext(pitch, brief),
    slots.map((slot) => ({ kind: "item" as const, hint: slot.hint })),
  );
  let weaponCount = 0;
  let foodCount = 0;
  const seed = hashSeed(worldId);
  slots.forEach((slot, index) => {
    const name = (names[index] || "").slice(0, 32);
    if (!name) return;
    const id = nid();
    let power = 0;
    let trait = "";
    let durability = 0;
    let heal = 0;
    if (slot.kind === "weapon") {
      const weapon = pack.weapons[weaponCount] ?? pack.weapons[0];
      power = weapon?.power ?? 28;
      durability = weapon?.durability ?? 20;
      weaponCount += 1;
    } else if (slot.kind === "armor") {
      power = pack.armor.power;
      durability = pack.armor.durability;
    } else if (slot.kind === "trinket") {
      trait = ["mp", "hit", "ward"][seed % 3] ?? "mp";
      durability = pack.trinket.durability;
    } else if (slot.kind === "food") {
      heal = pack.foods[foodCount] ?? pack.foods[0] ?? 20;
      foodCount += 1;
    }
    run(
      "INSERT INTO items (id, world_id, name, kind, note, power, trait, durability, heal) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      id,
      worldId,
      name,
      slot.kind,
      slot.kind === "token" ? "token" : "",
      power,
      trait,
      durability,
      heal,
    );
  });
  const keys = all<{ id: string }>("SELECT id FROM items WHERE world_id = ? AND kind = 'key' ORDER BY rowid", worldId);
  const last = keys[keys.length - 1];
  if (last) run("UPDATE worlds SET final_key_id = ? WHERE id = ?", last.id, worldId);
}

async function writeTutorialItems(worldId: string, brief: Brief, pitch: string): Promise<void> {
  const names = await nameBatch(briefContext(pitch, brief), [
    { kind: "item", hint: t("hint.cheap") },
    { kind: "item", hint: t("hint.plainWeapon") },
    { kind: "item", hint: t("hint.plainArmor") },
    { kind: "item", hint: t("hint.plainTrinket") },
  ]);
  const rows = [
    { name: names[0], kind: "trade", note: "tutorial-buy", price: 24, power: 0, durability: 0 },
    { name: names[1], kind: "weapon", note: "tutorial-kit", price: 0, power: 24, durability: 16 },
    { name: names[2], kind: "armor", note: "tutorial-kit", price: 0, power: 4, durability: 16 },
    { name: names[3], kind: "trinket", note: "tutorial-kit", price: 0, power: 0, durability: 16 },
  ];
  for (const row of rows) {
    const name = (row.name || "").slice(0, 32);
    if (!name) continue;
    run(
      "INSERT INTO items (id, world_id, name, kind, note, power, durability, price) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      nid(),
      worldId,
      name,
      row.kind,
      row.note,
      row.power,
      row.durability,
      row.price,
    );
  }
}

function ensureStartVillage(grid: Biome[][]): void {
  const towns: Array<[number, number]> = [];
  for (let y = 0; y < grid.length; y += 1) {
    for (let x = 0; x < (grid[y]?.length ?? 0); x += 1) {
      if (grid[y]?.[x] === "town") towns.push([x, y]);
    }
  }
  towns.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  const town = towns[0];
  if (!town) return;
  const dirs: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  if (dirs.some(([dx, dy]) => grid[town[1] + dy]?.[town[0] + dx] === "village")) return;
  for (const [dx, dy] of dirs) {
    const x = town[0] + dx;
    const y = town[1] + dy;
    if (grid[y]?.[x] === "wild") {
      grid[y][x] = "village";
      return;
    }
  }
  for (const [dx, dy] of dirs) {
    const x = town[0] + dx;
    const y = town[1] + dy;
    if (grid[y]?.[x] && grid[y][x] !== "town") {
      grid[y][x] = "village";
      return;
    }
  }
}

async function writeThreads(worldId: string, cells: Cell[], parentNote: string, brief: Brief, pitch: string): Promise<void> {
  const towns = cells.filter((cell) => cell.biome === "town").sort(byCoord);
  const villages = cells.filter((cell) => cell.biome === "village").sort(byCoord);
  const wilds = cells.filter((cell) => cell.biome === "wild").sort(byCoord);
  const start = startSpot(worldId);
  const giver = (start ? cells.find((cell) => cell.x === start.x && cell.y === start.y) : undefined) ?? towns[0] ?? cells[0];
  const near = cells
    .filter((cell) => Math.abs(cell.x - giver.x) + Math.abs(cell.y - giver.y) <= 2)
    .sort(byCoord);
  const visit = near.find((cell) => cell.biome === "village") ?? near[0] ?? villages[0] ?? giver;
  const kill = near.find((cell) => cell.biome !== "town") ?? wilds[0] ?? villages[0] ?? giver;
  const talk = near.find((cell) => !(cell.x === visit.x && cell.y === visit.y)) ?? near[0] ?? towns[1] ?? giver;
  const deliver = near.find((cell) => cell.x !== talk.x || cell.y !== talk.y) ?? talk;
  const homes = all<{ x: number; y: number; biome: Biome }>(
    "SELECT x, y, biome FROM regions WHERE world_id = ? AND boss_home = 1",
    worldId,
  );
  await nameSome(worldId, [giver, visit, kill, talk, deliver, ...homes], brief, pitch);
  const item = get<{ id: string; name: string }>(
    "SELECT id, name FROM items WHERE world_id = ? AND kind = 'trade' AND note != 'tutorial-buy' LIMIT 1",
    worldId,
  );
  const visitName = regionName(worldId, visit.x, visit.y);
  const killName = regionName(worldId, kill.x, kill.y);
  const planned = [
    { template: "visit", line: t("hint.visit", { place: visitName }), x: visit.x, y: visit.y, item: "", target: nid(), name: "", personName: "", personHint: t("hint.waiter", { place: visitName }) },
    { template: "kill", line: t("hint.kill", { place: killName }), x: kill.x, y: kill.y, item: "", target: "", name: killName, personName: "", personHint: "" },
    { template: "talk", line: t("hint.talk"), x: talk.x, y: talk.y, item: "", target: nid(), name: "", personName: "", personHint: t("hint.talkWait", { place: regionName(worldId, talk.x, talk.y) }) },
    {
      template: "deliver",
      line: item?.name ? t("hint.deliver", { item: shown("items", item.id) || item.name }) : "",
      x: deliver.x,
      y: deliver.y,
      item: item?.id ?? "",
      target: item ? nid() : "",
      name: item?.name ?? "",
      personName: "",
      personHint: t("hint.receiver", { place: regionName(worldId, deliver.x, deliver.y) }),
    },
  ];
  const pending = parentNote
    .split("\n")
    .filter((line) => line.startsWith("未了：") || line.startsWith("Unfinished:"))
    .map((line) => line.replace(/^(未了：|Unfinished:\s*)/, "").trim())
    .filter(Boolean);
  if (pending[0] && towns[1]) {
    planned.push({
      template: "talk",
      line: pending[0].slice(0, 40),
      x: towns[1].x,
      y: towns[1].y,
      item: "",
      target: nid(),
      name: "",
      personName: "",
      personHint: t("hint.fromElse"),
    });
  }
  const waiters = planned.filter((row) => row.personHint);
  const personNames = await nameBatch(
    briefContext(pitch, brief),
    waiters.map((row) => ({ kind: "person" as const, hint: row.personHint })),
  );
  waiters.forEach((row, index) => {
    row.personName = personNames[index] || "";
    if (row.template === "talk" || row.template === "visit") row.name = row.personName;
  });
  for (const row of planned) {
    if (row.template === "deliver" && !row.name) continue;
    if ((row.template === "talk" || row.template === "visit") && !row.personName) continue;
    run(
      `INSERT INTO threads (id, world_id, template, note, reserved_npc, target_ref, target_name, at_x, at_y, used)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      nid(),
      worldId,
      row.template,
      JSON.stringify({
        line: row.line.slice(0, 40),
        giverX: giver.x,
        giverY: giver.y,
        itemId: row.item,
        personName: row.personName,
      }),
      row.target,
      row.item,
      row.name,
      row.x,
      row.y,
    );
  }
  await writeSettlementThreads(worldId, cells, brief, pitch);
}

async function writeSettlementThreads(
  worldId: string,
  cells: Cell[],
  brief: Brief,
  pitch: string,
): Promise<void> {
  const homes = cells.filter((cell) => cell.biome === "town" || cell.biome === "village").sort(byCoord);
  const drafts: Array<{
    template: string;
    line: string;
    giverX: number;
    giverY: number;
    x: number;
    y: number;
    item: string;
    target: string;
    name: string;
    personName: string;
    personHint: string;
    after: number;
  }> = [];
  const trade = get<{ id: string; name: string }>(
    "SELECT id, name FROM items WHERE world_id = ? AND kind = 'trade' AND note != 'tutorial-buy' LIMIT 1",
    worldId,
  );
  for (const home of homes) {
    const near = cells.filter((cell) => Math.abs(cell.x - home.x) + Math.abs(cell.y - home.y) <= 2);
    const quota = home.biome === "town" ? 3 : 2;
    for (let index = 0; index < quota; index += 1) {
      const at = near[(index + home.x + home.y) % Math.max(1, near.length)] ?? home;
      const kind = index % 2 === 0 ? "visit" : at.biome === "town" ? "talk" : "kill";
      drafts.push({
        template: kind,
        line: kind === "kill" ? t("hint.kill", { place: regionName(worldId, at.x, at.y) }) : t("hint.visit", { place: regionName(worldId, at.x, at.y) }),
        giverX: home.x,
        giverY: home.y,
        x: at.x,
        y: at.y,
        item: "",
        target: kind === "visit" || kind === "talk" ? nid() : "",
        name: "",
        personName: "",
        personHint: kind === "kill" ? "" : t("hint.seek", { place: regionName(worldId, at.x, at.y) }),
        after: 0,
      });
    }
    const extra = home.biome === "town" ? 3 : 2;
    for (let index = 0; index < extra; index += 1) {
      const at = near[index % Math.max(1, near.length)] ?? home;
      drafts.push({
        template: trade && index === 0 ? "deliver" : "visit",
        line: (brief.truths[index % Math.max(1, brief.truths.length)] || t("hint.afterMain")).slice(0, 40),
        giverX: home.x,
        giverY: home.y,
        x: at.x,
        y: at.y,
        item: trade?.id ?? "",
        target: nid(),
        name: trade?.name ?? "",
        personName: "",
        personHint: t("hint.remember", { place: regionName(worldId, at.x, at.y) }),
        after: 1,
      });
    }
  }
  const waiters = drafts.filter((row) => row.personHint);
  const personNames = await nameBatch(
    briefContext(pitch, brief),
    waiters.map((row) => ({ kind: "person" as const, hint: row.personHint })),
  );
  waiters.forEach((row, index) => {
    row.personName = personNames[index] || "";
    if (row.template === "talk" || row.template === "visit" || row.template === "deliver") row.name = row.personName || row.name;
  });
  for (const row of drafts) {
    if ((row.template === "talk" || row.template === "visit" || row.template === "deliver") && !row.personName) continue;
    if (row.template === "deliver" && !row.item) row.template = "visit";
    run(
      `INSERT INTO threads (id, world_id, template, note, reserved_npc, target_ref, target_name, at_x, at_y, used)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      nid(),
      worldId,
      row.template,
      JSON.stringify({
        line: row.line.slice(0, 40),
        giverX: row.giverX,
        giverY: row.giverY,
        itemId: row.item,
        personName: row.personName,
        after: row.after,
      }),
      row.target,
      row.item,
      row.name,
      row.x,
      row.y,
    );
  }
}

function planKeys(worldId: string, cells: Cell[]): void {
  const keys = all<{ id: string; name: string }>(
    "SELECT id, name FROM items WHERE world_id = ? AND kind = 'key' ORDER BY name",
    worldId,
  );
  const locks = cells.filter((cell) => cell.biome !== "wild").sort(byCoord);
  const drops = cells.filter((cell) => cell.biome === "wild").sort(byCoord);
  keys.slice(0, 2).forEach((key, index) => {
    const lockAt = locks[index] ?? locks[0];
    const keyAt = drops[index] ?? drops[0] ?? locks[locks.length - 1];
    if (!lockAt || !keyAt) return;
    run(
      `INSERT INTO key_locks (id, world_id, item_id, lock_x, lock_y, key_x, key_y)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      nid(),
      worldId,
      key.id,
      lockAt.x,
      lockAt.y,
      keyAt.x,
      keyAt.y,
    );
  });
}

async function planBonds(worldId: string, cells: Cell[], brief: Brief, pitch: string): Promise<void> {
  const drafts = await inventBonds(briefContext(pitch, brief));
  const towns = cells.filter((cell) => cell.biome === "town").sort(byCoord);
  const villages = cells.filter((cell) => cell.biome === "village").sort(byCoord);
  const spots = [...towns, ...villages];
  const homes = spots.length ? spots : cells;
  const names = await nameBatch(
    briefContext(pitch, brief),
    drafts.flatMap((draft) => {
      const other: "prop" | "person" = draft.form === "thing" ? "prop" : "person";
      return [
        { kind: "person" as const, hint: draft.aRole },
        { kind: other, hint: draft.bRole },
      ];
    }),
  );
  const bonds: Bond[] = drafts.map((draft, index) => {
    const here = homes[index % homes.length] ?? cells[0];
    const there = homes[(index + 1) % homes.length] ?? here;
    const aId = nid();
    const bId = nid();
    const aName = names[index * 2] || "";
    const bName = names[index * 2 + 1] || "";
    if (draft.form === "thing" && bName) {
      run(
        "INSERT INTO items (id, world_id, name, kind, note, relations) VALUES (?, ?, ?, 'thing', ?, ?)",
        bId,
        worldId,
        bName,
        t("bond.note", { name: aName, bond: draft.bond }).slice(0, 80),
        relationsJson([{ id: aId, of: "npc", bond: draft.bond, cares: false, theirCare: draft.cares }]),
      );
    }
    return {
      bond: draft.bond,
      say: draft.say,
      wronged: draft.wronged,
      cares: draft.cares,
      mark: draft.mark,
      a: { id: aId, name: aName, form: "person", x: here.x, y: here.y, role: draft.aRole },
      b: { id: bId, name: bName, form: draft.form, x: there.x, y: there.y, role: draft.bRole },
    };
  });
  run("UPDATE worlds SET kin_json = ? WHERE id = ?", JSON.stringify(bonds), worldId);
}

async function writePeople(world: WorldRow, region: RegionRow, count: number, near: string[]): Promise<Person[]> {
  if (count <= 0 && region.biome === "wild") {
    const reserved = reservedPeople(world.id, region);
    if (!reserved.length) return [];
  }
  const forced: Person[] = bondedPeople(world.kin_json, region);
  for (const reserved of reservedPeople(world.id, region)) {
    if (forced.some((row) => row.id === reserved.id)) continue;
    if (get<{ id: string }>("SELECT id FROM npcs WHERE id = ?", reserved.id)) continue;
    forced.push(person(reserved.id, reserved.name, "", undefined));
  }
  const need = Math.max(count, forced.length, region.biome === "wild" ? 0 : 1);
  const known = all<{ name: string }>(
    "SELECT npcs.name AS name FROM npcs JOIN regions ON regions.id = npcs.region_id WHERE regions.world_id = ?",
    world.id,
  );
  const names = await nameGaps(
    worldContext(world, [...known.map((row) => row.name), region.name]),
    Array.from({ length: need }, (_, index) => ({ kind: "person" as const, hint: forced[index]?.role || t("hint.resident", { place: region.name }) })),
    Array.from({ length: need }, (_, index) => forced[index]?.name || ""),
  );
  const bias = player()?.open_skill
    ? currentLang() === "en"
      ? `\nMay lean toward: ${player()?.open_skill}`
      : `\n可以偏向：${player()?.open_skill}`
    : "";
  const data = await completeJson(
    skillText("npc", currentLang()),
    currentLang() === "en"
      ? `Tone: ${world.tone}\nPlace: ${region.name} (${region.biome})\nCount: ${need}\nUse names in order, do not rename: ${names.join(", ")}\nNearby sightings: ${near.join("; ") || "none"}\nDo not reuse these names: ${known.map((row) => row.name).join(", ") || "none"}${bias}`
      : `调子：${world.tone}\n地点：${region.name}（${region.biome}）\n人数：${need}\n名字按顺序使用，不要改名：${names.join("、")}\n附近见闻：${near.join("；") || "没有"}\n不要再用这些名字：${known.map((row) => row.name).join("、") || "无"}${bias}`,
  );
  const incoming = arrayOf(data, "npcs");
  const people: Person[] = [];
  for (let index = 0; index < need; index += 1) {
    const preset = forced[index];
    const row = (incoming[index] ?? {}) as Record<string, unknown>;
    const rules = Array.isArray(row.rules) ? row.rules : [];
    const name = (names[index] || "").slice(0, 32);
    if (!name) continue;
    people.push({
      id: preset?.id || nid(),
      name,
      role: text(row.role, preset?.role || "").slice(0, 32),
      voice: text(row.voice, t("npc.voice")).slice(0, 80),
      cares: text(row.cares, preset?.cares || t("npc.cares")).slice(0, 80),
      never: text(row.never, t("npc.never")).slice(0, 80),
      publicLine: text(row.publicLine, preset?.publicLine || "").slice(0, 40),
      shop: Boolean(row.shop),
      form: preset?.form || "person",
      link: preset?.link,
      relations: preset?.relations ?? [],
      rules: [
        ...rules.map(normalizeRule).filter((rule): rule is Person["rules"][number] => Boolean(rule)),
        ...(preset?.rules ?? []),
      ],
      sex: sexOf(row.sex),
      age: ageOf(row.age),
      look: text(row.look, "").slice(0, 40),
      mark: preset?.mark ?? "",
    });
  }
  if (region.biome !== "wild" && people.length && !people.some((row) => row.shop)) {
    const keeper = [...people].reverse().find((row) => row.form !== "pet") ?? people[people.length - 1];
    keeper.shop = true;
  }
  const kept = people.slice(0, Math.max(need, 1));
  await fillLooks(world, kept);
  return kept;
}

const AGES = ["少年", "青年", "中年", "年老"];

function sexOf(value: unknown): string {
  const sex = text(value, "").toLowerCase();
  if (sex === "男" || sex === "女") return text(value, "");
  if (sex.includes("女") || sex === "female" || sex === "woman" || sex === "f") return "女";
  if (sex.includes("男") || sex === "male" || sex === "man" || sex === "m") return "男";
  return "";
}

function ageOf(value: unknown): string {
  const age = text(value, "");
  const hit = AGES.find((band) => age.includes(band));
  if (hit) return hit;
  const low = age.toLowerCase();
  if (low.includes("youth") || low.includes("teen")) return "少年";
  if (low.includes("young")) return "青年";
  if (low.includes("middle")) return "中年";
  if (low.includes("old") || low.includes("elder")) return "年老";
  return "";
}

function offlineBody(id: string): { sex: string; age: string } {
  const n = hashSeed(id);
  return { sex: n % 2 ? "女" : "男", age: AGES[n % AGES.length] ?? "青年" };
}

async function fillLooks(world: WorldRow, people: Person[]): Promise<void> {
  const missing = people.filter((person) => !person.sex || !person.age || (person.mark && !person.look.includes(person.mark)));
  if (missing.length) {
    const data = await completeJson(
      currentLang() === "en"
        ? "Do not invent names. For each person write sex (male or female), age (youth, young, middle, or old), and look (one or two visible traits, no inner thoughts). If a shared mark is given, look must include it. Write in English. Return only JSON: {\"people\":[{\"sex\":\"\",\"age\":\"\",\"look\":\"\"}]}. Count and order must match."
        : "不要起名。给每个人写 sex（男或女）、age（少年、青年、中年、年老之一）、look（一两句能看见的外貌，不要写心理）。若给了共同特征，look 里必须带上它。只返回 JSON：{\"people\":[{\"sex\":\"\",\"age\":\"\",\"look\":\"\"}]}。人数和顺序一致。",
      currentLang() === "en"
        ? `${people.map((person) => `${person.name} shared mark: ${person.mark || "none"}`).join("\n")}\nTone: ${world.tone}`
        : `${people.map((person) => `${person.name} 共同特征：${person.mark || "无"}`).join("\n")}\n调子：${world.tone}`,
    );
    const rows = arrayOf(data, "people");
    if (rows.length) {
      people.forEach((person, index) => {
        const row = (rows[index] ?? {}) as Record<string, unknown>;
        person.sex = sexOf(row.sex) || person.sex;
        person.age = ageOf(row.age) || person.age;
        const look = text(row.look, "").slice(0, 40);
        if (look) person.look = look;
      });
    }
  }
  for (const person of people) {
    const body = offlineBody(person.id);
    if (!person.sex) person.sex = body.sex;
    if (!person.age) person.age = body.age;
    if (person.mark && person.look && !person.look.includes(person.mark)) person.look = `${person.look}${currentLang() === "en" ? ", " : "，"}${person.mark}`.slice(0, 40);
    else if (person.mark && !person.look) person.look = person.mark;
  }
}

async function writeProps(world: WorldRow, region: RegionRow, _count: number): Promise<PropPlan[]> {
  const locks = all<{ item_id: string; name: string }>(
    `SELECT key_locks.item_id AS item_id, items.name AS name
     FROM key_locks JOIN items ON items.id = key_locks.item_id
     WHERE key_locks.world_id = ? AND key_locks.lock_x = ? AND key_locks.lock_y = ?`,
    world.id,
    region.x,
    region.y,
  );
  const props: PropPlan[] = [];
  if (locks.length) {
    const named = await nameBatch(
      worldContext(world, [region.name]),
      locks.map((lock) => ({ kind: "prop" as const, hint: t("hint.lock", { name: shown("items", lock.item_id) || lock.name }) })),
    );
    const bias = player()?.open_skill
      ? currentLang() === "en"
        ? `\nMay lean toward: ${player()?.open_skill}`
        : `\n可以偏向：${player()?.open_skill}`
      : "";
    const data = await completeJson(
      skillText("prop", currentLang()),
      currentLang() === "en"
        ? `Tone: ${world.tone}\nPlace: ${region.name}\nUse names in order, do not rename: ${named.join(", ")}\nIf there is a lock, the key name is: ${locks.map((lock) => shown("items", lock.item_id) || lock.name).join(", ")}${bias}`
        : `调子：${world.tone}\n地点：${region.name}\n名字按顺序使用，不要改名：${named.join("、")}\n若有锁，钥匙的名字是：${locks.map((lock) => lock.name).join("、")}${bias}`,
    );
    const incoming = arrayOf(data, "props");
    for (let index = 0; index < locks.length; index += 1) {
      const lock = locks[index];
      const row = (incoming[index] ?? {}) as Record<string, unknown>;
      const name = (named[index] || "").slice(0, 32);
      if (!name || !lock) continue;
      props.push({
        name,
        reply: text(row.reply, t("log.lockNeed", { name: shown("items", lock.item_id) || lock.name })).slice(0, 80),
        locked: true,
        keyItem: lock.item_id,
        keyName: lock.name,
        itemId: "",
      });
    }
  }
  for (const thing of thingsAt(world.kin_json, region)) {
    if (props.some((prop) => prop.name === thing.name)) continue;
    props.push({ name: thing.name, reply: thing.reply, locked: false, keyItem: "", keyName: "", itemId: thing.itemId });
  }
  return props;
}

async function writeMonsters(world: WorldRow, region: RegionRow, count: number, starter = false): Promise<Mob[]> {
  if (count <= 0 || region.biome === "town") return [];
  const keys = all<{ id: string; name: string }>(
    `SELECT items.id AS id, items.name AS name
     FROM key_locks JOIN items ON items.id = key_locks.item_id
     WHERE key_locks.world_id = ? AND key_locks.key_x = ? AND key_locks.key_y = ?`,
    world.id,
    region.x,
    region.y,
  );
  const need = Math.max(count, keys.length);
  const normals = all<KindRow>("SELECT * FROM monster_kinds WHERE world_id = ? AND size = 'normal' ORDER BY slot", world.id);
  const large = get<KindRow>("SELECT * FROM monster_kinds WHERE world_id = ? AND size = 'large' ORDER BY slot LIMIT 1", world.id);
  let largeLeft = 0;
  if (!starter && large && region.biome === "wild") largeLeft = 1;
  if (!starter && large && region.biome === "village" && need >= 2 && hashSeed(region.id) % 2 === 0) largeLeft = 1;
  const mobs: Mob[] = [];
  for (let index = 0; index < need; index += 1) {
    const useLarge = largeLeft > 0 && index === need - 1;
    if (useLarge) largeLeft -= 1;
    const kind = useLarge ? large : normals[index % Math.max(1, normals.length)];
    if (!kind?.name) continue;
    const key = keys[index];
    const mob = mobFromKind(kind, region.biome, key?.id ?? "");
    if (starter && !useLarge) softenStarter(mob, index);
    mobs.push(mob);
  }
  return mobs;
}

function layDown(world: WorldRow, region: RegionRow, tiles: string[][], spots: Array<[number, number]>, people: Person[], props: PropPlan[], mobs: Mob[]): void {
  const cursor = { n: 0 };
  const take = (): [number, number] | null => {
    const spot = spots[cursor.n];
    if (!spot) return null;
    cursor.n += 1;
    if (tiles[spot[1]][spot[0]] === "+") tiles[spot[1]][spot[0]] = floorChar(region.biome);
    return spot;
  };
  for (const person of people) {
    if (get<{ id: string }>("SELECT id FROM npcs WHERE id = ?", person.id)) continue;
    const spot = take();
    if (!spot) break;
    const shelf = person.shop ? shopStock(world.id, region) : { stock: "[]", hold: 0 };
    run(
      `INSERT INTO npcs (id, region_id, x, y, name, role, voice, cares, never, public_line, shop, stock, stock_hold, relations, sex, age, look)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      person.id,
      region.id,
      spot[0],
      spot[1],
      person.name,
      person.role,
      person.voice,
      person.cares,
      person.never,
      person.publicLine,
      person.shop ? 1 : 0,
      shelf.stock,
      shelf.hold,
      relationsJson(person.relations),
      person.sex,
      person.age,
      person.look,
    );
    if (person.link) {
      if (person.link.cares) addRule(person.id, "enemy_of", person.link.id, "angry", speak(person.link.wronged, person.link.name));
      const other = get<{ id: string }>("SELECT id FROM npcs WHERE id = ?", person.link.id);
      if (other) remember(person.link.id, t("bond.treats", { name: person.name, bond: person.link.bond }));
    }
    for (const rule of person.rules) {
      const ref = resolveRef(world.id, rule.ref);
      if (!ref) continue;
      addRule(person.id, rule.when, ref, rule.effect, rule.line);
    }
  }
  for (const prop of props) {
    const spot = take();
    if (!spot) break;
    run(
      `INSERT INTO props (id, region_id, x, y, name, fact, replies, locked_replies, open_replies, layer, key_item_id, item_id, opens_obstacle)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      nid(),
      region.id,
      spot[0],
      spot[1],
      prop.name,
      prop.reply,
      JSON.stringify([prop.reply]),
      JSON.stringify(prop.locked ? [t("log.lockNeed", { name: prop.keyName })] : []),
      JSON.stringify(prop.locked ? [t("log.unlocked")] : []),
      prop.locked ? "locked" : "normal",
      prop.keyItem || null,
      prop.itemId || null,
      prop.locked ? 1 : 0,
    );
    if (prop.locked) {
      run(
        "UPDATE key_locks SET lock_placed = 1 WHERE world_id = ? AND lock_x = ? AND lock_y = ? AND item_id = ?",
        world.id,
        region.x,
        region.y,
        prop.keyItem,
      );
    }
  }
  for (const mob of mobs) {
    const spot = take();
    if (!spot) break;
    run(
      `INSERT INTO monsters (id, region_id, x, y, name, verb, hp, max_hp, dmg, gold_min, gold_max, loot_item_id, respawn_steps, boss,
        mp, max_mp, skill_a_name, skill_a_effect, skill_a_cost, skill_b_name, skill_b_effect, skill_b_cost, charge_name, temperament, kind_id, final_boss)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      nid(),
      region.id,
      spot[0],
      spot[1],
      mob.name,
      mob.verb,
      mob.hp,
      mob.hp,
      mob.dmg,
      mob.goldMin,
      mob.goldMax,
      mob.loot || null,
      mob.respawn,
      mob.boss ? 1 : 0,
      mob.maxMp,
      mob.maxMp,
      mob.skillAName,
      mob.skillAEffect,
      mob.skillACost,
      mob.skillBName,
      mob.skillBEffect,
      mob.skillBCost,
      mob.chargeName,
      mob.temperament,
      mob.kindId,
      mob.finalBoss ? 1 : 0,
    );
    if (mob.loot) {
      run(
        "UPDATE key_locks SET key_placed = 1 WHERE world_id = ? AND key_x = ? AND key_y = ? AND item_id = ?",
        world.id,
        region.x,
        region.y,
        mob.loot,
      );
    }
  }
}

async function forceReserved(world: WorldRow, region: RegionRow, tiles: string[][]): Promise<void> {
  const spots = sideSpots(tiles);
  const used = new Set(
    [
      ...all<{ x: number; y: number }>("SELECT x, y FROM npcs WHERE region_id = ?", region.id),
      ...all<{ x: number; y: number }>("SELECT x, y FROM props WHERE region_id = ?", region.id),
      ...all<{ x: number; y: number }>("SELECT x, y FROM monsters WHERE region_id = ?", region.id),
    ].map((cell) => `${cell.x},${cell.y}`),
  );
  const take = (): [number, number] | null => {
    const spot = spots.find((cell) => !used.has(`${cell[0]},${cell[1]}`));
    if (!spot) return null;
    used.add(`${spot[0]},${spot[1]}`);
    if (tiles[spot[1]][spot[0]] === "+") tiles[spot[1]][spot[0]] = floorChar(region.biome);
    return spot;
  };
  for (const reserved of reservedPeople(world.id, region)) {
    const exists = get<{ id: string }>("SELECT id FROM npcs WHERE id = ?", reserved.id);
    if (exists || !reserved.name) continue;
    const spot = take();
    if (!spot) break;
    run(
      `INSERT INTO npcs (id, region_id, x, y, name, role, voice, cares, never, public_line, shop, stock, sex, age, look)
       VALUES (?, ?, ?, ?, ?, '', '', '', '', '', 0, '[]', ?, ?, '')`,
      reserved.id,
      region.id,
      spot[0],
      spot[1],
      reserved.name,
      offlineBody(reserved.id).sex,
      offlineBody(reserved.id).age,
    );
  }
  const missingLocks = all<{ item_id: string; name: string }>(
    `SELECT key_locks.item_id AS item_id, items.name AS name
     FROM key_locks JOIN items ON items.id = key_locks.item_id
     WHERE key_locks.world_id = ? AND key_locks.lock_x = ? AND key_locks.lock_y = ? AND key_locks.lock_placed = 0`,
    world.id,
    region.x,
    region.y,
  );
  const lockNames = await nameBatch(
    worldContext(world, [region.name]),
    missingLocks.map((lock) => ({ kind: "prop" as const, hint: t("hint.lock", { name: shown("items", lock.item_id) || lock.name }) })),
  );
  missingLocks.forEach((lock, index) => {
    const name = lockNames[index] || "";
    if (!name) return;
    const spot = take();
    if (!spot) return;
    const fact = t("log.lockNeed", { name: shown("items", lock.item_id) || lock.name });
    run(
      `INSERT INTO props (id, region_id, x, y, name, fact, replies, locked_replies, open_replies, layer, key_item_id, opens_obstacle)
       VALUES (?, ?, ?, ?, ?, ?, '[]', ?, '[]', 'locked', ?, 1)`,
      nid(),
      region.id,
      spot[0],
      spot[1],
      name,
      fact,
      JSON.stringify([fact]),
      lock.item_id,
    );
    run("UPDATE key_locks SET lock_placed = 1 WHERE world_id = ? AND item_id = ? AND lock_x = ? AND lock_y = ?", world.id, lock.item_id, region.x, region.y);
  });
  if (region.biome === "town") return;
  const missingKeys = all<{ item_id: string; name: string }>(
    `SELECT key_locks.item_id AS item_id, items.name AS name
     FROM key_locks JOIN items ON items.id = key_locks.item_id
     WHERE key_locks.world_id = ? AND key_locks.key_x = ? AND key_locks.key_y = ? AND key_locks.key_placed = 0`,
    world.id,
    region.x,
    region.y,
  );
  const keeperNames = await nameBatch(
    worldContext(world, [region.name]),
    missingKeys.map((key) => ({ kind: "monster" as const, hint: t("hint.drop", { name: shown("items", key.item_id) || key.name }) })),
  );
  missingKeys.forEach((key, index) => {
    const name = keeperNames[index] || "";
    if (!name) return;
    const spot = take();
    if (!spot) return;
    const kind = get<KindRow>(
      "SELECT * FROM monster_kinds WHERE world_id = ? AND size = 'normal' ORDER BY slot LIMIT 1",
      world.id,
    );
    const weak = starterHere(world.id, region) ? STARTER_NORMAL[index % STARTER_NORMAL.length] : undefined;
    run(
      `INSERT INTO monsters (id, region_id, x, y, name, verb, hp, max_hp, dmg, gold_min, gold_max, loot_item_id, respawn_steps, kind_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 36, ?)`,
      nid(),
      region.id,
      spot[0],
      spot[1],
      name,
      "扑",
      weak?.hp ?? kind?.hp ?? NORMAL_KINDS[0].hp,
      weak?.hp ?? kind?.hp ?? NORMAL_KINDS[0].hp,
      weak?.dmg ?? kind?.dmg ?? NORMAL_KINDS[0].dmg,
      weak?.goldMin ?? kind?.gold_min ?? NORMAL_KINDS[0].goldMin,
      weak?.goldMax ?? kind?.gold_max ?? NORMAL_KINDS[0].goldMax,
      key.item_id,
      kind?.id ?? "",
    );
    run("UPDATE key_locks SET key_placed = 1 WHERE world_id = ? AND item_id = ? AND key_x = ? AND key_y = ?", world.id, key.item_id, region.x, region.y);
  });
}

async function ensureCollector(world: WorldRow, region: RegionRow, tiles: string[][]): Promise<void> {
  if (region.biome !== "town") return;
  const exists = get<{ id: string }>(
    "SELECT npcs.id AS id FROM npcs JOIN regions ON regions.id = npcs.region_id WHERE regions.world_id = ? AND npcs.collector = 1 LIMIT 1",
    world.id,
  );
  if (exists) return;
  const names = await nameBatch(worldContext(world, [region.name]), [{ kind: "person", hint: t("hint.collector") }]);
  const name = (names[0] || "").slice(0, 32);
  if (!name) return;
  const spots = sideSpots(tiles);
  const used = new Set(
    [
      ...all<{ x: number; y: number }>("SELECT x, y FROM npcs WHERE region_id = ?", region.id),
      ...all<{ x: number; y: number }>("SELECT x, y FROM props WHERE region_id = ?", region.id),
      ...all<{ x: number; y: number }>("SELECT x, y FROM monsters WHERE region_id = ?", region.id),
    ].map((cell) => `${cell.x},${cell.y}`),
  );
  const spot = spots.find((cell) => !used.has(`${cell[0]},${cell[1]}`)) ?? [Math.floor((tiles[0]?.length ?? 2) / 2), Math.floor(tiles.length / 2)];
  const body = offlineBody(nid());
  run(
    `INSERT INTO npcs (id, region_id, x, y, name, role, voice, cares, never, public_line, shop, collector, stock, sex, age, look)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, 1, '[]', ?, ?, '')`,
    nid(),
    region.id,
    spot[0],
    spot[1],
    name,
    t("npc.collector"),
    t("npc.voice"),
    t("npc.cares"),
    t("npc.never"),
    body.sex,
    body.age,
  );
}

async function ensureRest(world: WorldRow, region: RegionRow, tiles: string[][]): Promise<void> {
  if (region.biome === "wild") return;
  const start = startSpot(world.id);
  const starter = Boolean(start && firstWorldOf(world.id) && start.x === region.x && start.y === region.y);
  if (!starter && region.biome === "village" && hashSeed(region.id) % 2 === 1) return;
  const exists = get<{ id: string }>("SELECT id FROM props WHERE region_id = ? AND heals = 1 LIMIT 1", region.id);
  if (exists) return;
  const named = async () => {
    const names = await nameBatch(worldContext(world, [region.name]), [{ kind: "prop", hint: t("hint.heal") }]);
    return (names[0] || "").slice(0, 32);
  };
  let name = await named();
  if (!name) name = await named();
  if (!name) return;
  const used = new Set(
    [
      ...all<{ x: number; y: number }>("SELECT x, y FROM npcs WHERE region_id = ?", region.id),
      ...all<{ x: number; y: number }>("SELECT x, y FROM props WHERE region_id = ?", region.id),
      ...all<{ x: number; y: number }>("SELECT x, y FROM monsters WHERE region_id = ?", region.id),
    ].map((cell) => `${cell.x},${cell.y}`),
  );
  const open = (cells: Array<[number, number]>) => cells.find((cell) => !used.has(`${cell[0]},${cell[1]}`) && tiles[cell[1]]?.[cell[0]] !== "+");
  const spot = open(sideSpots(tiles)) ?? open(tiles.flatMap((row, y) => [...row].map((_, x) => [x, y] as [number, number])));
  if (!spot) return;
  const reply = t("heal.reply", { name });
  run(
    `INSERT INTO props (id, region_id, x, y, name, fact, replies, layer, heals)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'normal', 1)`,
    nid(),
    region.id,
    spot[0],
    spot[1],
    name,
    reply,
    JSON.stringify([reply]),
  );
}

async function placeFinalLock(world: WorldRow, region: RegionRow, tiles: string[][]): Promise<void> {
  const keyId = get<{ final_key_id: string }>("SELECT final_key_id FROM worlds WHERE id = ?", world.id)?.final_key_id ?? "";
  const key = keyId ? get<{ name: string }>("SELECT name FROM items WHERE id = ?", keyId) : undefined;
  if (!keyId || !key?.name) return;
  const exists = get<{ id: string }>("SELECT id FROM props WHERE region_id = ? AND key_item_id = ? LIMIT 1", region.id, keyId);
  if (exists) return;
  const names = await nameBatch(worldContext(world, [region.name, key.name]), [{ kind: "prop", hint: t("hint.lock", { name: shown("items", keyId) || key.name }) }]);
  const name = (names[0] || "").slice(0, 32);
  if (!name) return;
  const used = new Set(
    [
      ...all<{ x: number; y: number }>("SELECT x, y FROM npcs WHERE region_id = ?", region.id),
      ...all<{ x: number; y: number }>("SELECT x, y FROM props WHERE region_id = ?", region.id),
      ...all<{ x: number; y: number }>("SELECT x, y FROM monsters WHERE region_id = ?", region.id),
    ].map((cell) => `${cell.x},${cell.y}`),
  );
  const boss = get<{ x: number; y: number }>("SELECT x, y FROM monsters WHERE region_id = ? AND final_boss = 1 LIMIT 1", region.id);
  const near = boss
    ? ([[boss.x + 1, boss.y], [boss.x - 1, boss.y], [boss.x, boss.y + 1], [boss.x, boss.y - 1]] as Array<[number, number]>)
    : [];
  const open = (cells: Array<[number, number]>) => cells.find((cell) => !used.has(`${cell[0]},${cell[1]}`) && tiles[cell[1]]?.[cell[0]] !== "+");
  const spot = open(near) ?? open(sideSpots(tiles));
  if (!spot) return;
  const fact = t("log.lockNeed", { name: shown("items", keyId) || key.name });
  run(
    `INSERT INTO props (id, region_id, x, y, name, fact, replies, locked_replies, open_replies, layer, key_item_id, opens_obstacle)
     VALUES (?, ?, ?, ?, ?, ?, '[]', ?, '[]', 'locked', ?, 1)`,
    nid(),
    region.id,
    spot[0],
    spot[1],
    name,
    fact,
    JSON.stringify([fact]),
    keyId,
  );
}

function planBossHomes(worldId: string, cells: Cell[]): void {
  const towns = cells.filter((cell) => cell.biome === "town").sort(byCoord);
  const home = towns[0] ?? cells[0];
  if (!home) return;
  const count = bossCountFor(cells.length);
  const split = count >= 5
    ? { town: 1, village: 1, wild: 3 }
    : count === 4
      ? { town: 1, village: 1, wild: 2 }
      : { town: 1, village: 1, wild: 1 };
  const picked: Cell[] = [];
  const take = (biome: Biome, need: number): number => {
    const pool = cells.filter((cell) => cell.biome === biome && !picked.some((row) => row.x === cell.x && row.y === cell.y));
    const got = farthest(pool, home, picked, need);
    picked.push(...got);
    return got.length;
  };
  const wildShort = split.wild - take("wild", split.wild);
  const villageShort = split.village + Math.max(0, wildShort) - take("village", split.village + Math.max(0, wildShort));
  take("town", split.town + Math.max(0, villageShort));
  for (const cell of picked) {
    run("UPDATE regions SET boss_home = 1 WHERE world_id = ? AND x = ? AND y = ?", worldId, cell.x, cell.y);
  }
}

function farthest(pool: Cell[], home: Cell, picked: Cell[], count: number): Cell[] {
  const left = [...pool];
  const got: Cell[] = [];
  while (got.length < count && left.length) {
    let best = 0;
    let bestScore = -1;
    const anchored = [...picked, ...got];
    left.forEach((cell, index) => {
      const away = Math.abs(cell.x - home.x) + Math.abs(cell.y - home.y);
      const spread = anchored.reduce((min, other) => Math.min(min, Math.abs(cell.x - other.x) + Math.abs(cell.y - other.y)), 99);
      const score = away + (anchored.length ? spread : 0);
      if (score > bestScore) {
        bestScore = score;
        best = index;
      }
    });
    const cell = left.splice(best, 1)[0];
    if (cell) got.push(cell);
  }
  return got;
}

async function writeBoss(world: WorldRow, region: RegionRow): Promise<Mob[]> {
  const named = await nameBatch(worldContext(world, [region.name]), [{ kind: "monster", hint: t("hint.boss") }]);
  const name = (named[0] || "").slice(0, 32);
  if (!name) return [];
  const pack = ratedOf(world.id);
  const effects = await askEffects(world.pitch, world.tone, hashSeed(`${region.id}:boss`), 2);
  const names = await nameBatch(worldContext(world, [region.name, name]), [
    { kind: "skill", hint: effectHint(effects[0] ?? "heavy") },
    { kind: "skill", hint: effectHint(effects[1] ?? "guard") },
    { kind: "skill", hint: effectHint("charge") },
  ]);
  const first = effects[0] ?? "heavy";
  const second = effects[1] ?? "guard";
  return [
    blankMob({
      name,
      hp: pack.boss.hp,
      dmg: pack.boss.dmg,
      respawn: 0,
      loot: "",
      boss: true,
      finalBoss: region.boss_role === "final",
      goldMin: BOSS_STATS.goldMin,
      goldMax: BOSS_STATS.goldMax,
      maxMp: 100,
      skillAName: names[0] ?? "",
      skillAEffect: first,
      skillACost: effectCost(first),
      skillBName: names[1] ?? "",
      skillBEffect: second,
      skillBCost: effectCost(second),
      chargeName: names[2] ?? "",
      temperament: await temperamentOf(world, name),
    }),
  ];
}

function offerQuests(worldId: string, region: RegionRow): void {
  const people = all<{ id: string; name: string }>("SELECT id, name FROM npcs WHERE region_id = ? ORDER BY shop ASC, rowid", region.id);
  if (!people.length) return;
  const active = get<{ n: number }>("SELECT COUNT(*) AS n FROM quests WHERE status = 'active'")?.n ?? 0;
  if (active >= 3) return;
  let cursor = 0;
  let offered = 0;
  const guideId = get<{ guide_id: string }>("SELECT guide_id FROM worlds WHERE id = ?", worldId)?.guide_id ?? "";
  const hero = player()?.name || get<{ hero_name: string }>("SELECT hero_name FROM worlds WHERE id = ?", worldId)?.hero_name || "";
  const threads = all<{
    id: string;
    template: string;
    note: string;
    reserved_npc: string;
    target_ref: string;
    target_name: string;
    at_x: number;
    at_y: number;
  }>(
    `SELECT id, template, note, reserved_npc, target_ref, target_name, at_x, at_y FROM threads
     WHERE world_id = ? AND used = 0
     ORDER BY CASE WHEN template = 'boss' THEN 0 ELSE 1 END, rowid`,
    worldId,
  );
  for (const thread of threads) {
    if (offered >= 2) break;
    const note = JSON.parse(thread.note || "{}") as { line?: string; giverX?: number; giverY?: number; itemId?: string; personName?: string };
    const hard = thread.template === "boss";
    const guideHere = Boolean(guideId && people.some((row) => row.id === guideId));
    if (hard) {
      if (!guideHere) continue;
    } else if (note.giverX !== region.x || note.giverY !== region.y) {
      continue;
    }
    const targetRef = thread.template === "deliver"
      ? `${note.itemId || thread.target_ref}|${thread.reserved_npc}`
      : thread.template === "talk"
        ? thread.reserved_npc
        : regionIdAt(worldId, thread.at_x, thread.at_y);
    const giver = hard && guideId ? people.find((row) => row.id === guideId) : people[cursor % people.length];
    if (!hard) cursor += 1;
    if (!giver) continue;
    const cared = upsetIfWronged(giver.id);
    const gold = hard ? 0 : 8;
    const reward = hard ? null : rewardItem(worldId, note.itemId || "");
    const place = thread.template === "talk" || thread.template === "deliver" ? regionName(worldId, thread.at_x, thread.at_y) : thread.target_name;
    const person = note.personName || thread.target_name;
    const item = thread.template === "deliver" ? thread.target_name : "";
    const say = draftSay({
      template: thread.template,
      giver: giver.name,
      place,
      person,
      item,
      player: hero,
      reward: draftReward(gold, reward),
    });
    const id = nid();
    run(
      `INSERT INTO quests (id, giver_id, template, target_ref, target_name, count_need, count_have, status, reward_gold, reward_item, phrase, say, brief, allow_betray)
       VALUES (?, ?, ?, ?, ?, 1, 0, 'offered', ?, ?, ?, ?, ?, ?)`,
      id,
      giver.id,
      thread.template,
      targetRef,
      thread.target_name,
      gold,
      reward,
      (note.line || thread.target_name).slice(0, 40),
      say,
      "",
      hard ? 0 : cared ? 1 : 0,
    );
    const stored = get<QuestRow>("SELECT * FROM quests WHERE id = ?", id);
    if (stored) run("UPDATE quests SET brief = ? WHERE id = ?", liveBrief(stored), id);
    run("UPDATE threads SET used = 1 WHERE id = ?", thread.id);
    offered += 1;
    if (giver.name) journal(t("log.ask", { name: shown("npcs", giver.id) || giver.name }), player()?.steps ?? 0);
  }
}

async function ensureWorldReady(world: WorldRow): Promise<void> {
  if (world.kin_json) return;
  const generated = get<{ n: number }>("SELECT COUNT(*) AS n FROM regions WHERE world_id = ? AND generated = 1", world.id)?.n ?? 0;
  if (generated === 0) return;
  const cells = all<{ x: number; y: number; biome: Biome }>(
    "SELECT x, y, biome FROM regions WHERE world_id = ? ORDER BY y, x",
    world.id,
  );
  const brief = briefFromWorld(world);
  await step(t("gen.bonds"), () => planBonds(world.id, cells, brief, world.pitch));
  world.kin_json = get<{ kin_json: string }>("SELECT kin_json FROM worlds WHERE id = ?", world.id)?.kin_json ?? "";
  plantDeferredBonds(world);
}

function plantDeferredBonds(world: WorldRow): void {
  const regions = all<RegionRow>(
    "SELECT id, world_id, x, y, biome, name, generated, boss_home FROM regions WHERE world_id = ? AND generated = 1",
    world.id,
  );
  for (const region of regions) {
    const tiles = parseTiles(region.id);
    if (!tiles.length) continue;
    const used = new Set(
      [
        ...all<{ x: number; y: number }>("SELECT x, y FROM npcs WHERE region_id = ?", region.id),
        ...all<{ x: number; y: number }>("SELECT x, y FROM props WHERE region_id = ?", region.id),
        ...all<{ x: number; y: number }>("SELECT x, y FROM monsters WHERE region_id = ?", region.id),
      ].map((cell) => `${cell.x},${cell.y}`),
    );
    const take = (): [number, number] | null => {
      const spot = sideSpots(tiles).find((cell) => !used.has(`${cell[0]},${cell[1]}`));
      if (!spot) return null;
      used.add(`${spot[0]},${spot[1]}`);
      if (tiles[spot[1]][spot[0]] === "+") tiles[spot[1]][spot[0]] = floorChar(region.biome);
      return spot;
    };
    for (const who of bondedPeople(world.kin_json, region)) {
      if (get<{ id: string }>("SELECT id FROM npcs WHERE id = ?", who.id)) continue;
      const spot = take();
      if (!spot) break;
      run(
        `INSERT INTO npcs (id, region_id, x, y, name, role, voice, cares, never, public_line, shop, stock, relations, sex, age, look)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '[]', ?, ?, ?, ?)`,
        who.id,
        region.id,
        spot[0],
        spot[1],
        who.name,
        who.role,
        who.voice,
        who.cares,
        who.never,
        who.publicLine,
        JSON.stringify(who.relations),
        who.sex || offlineBody(who.id).sex,
        who.age || offlineBody(who.id).age,
        who.look,
      );
    }
    for (const thing of thingsAt(world.kin_json, region)) {
      if (get<{ id: string }>("SELECT id FROM props WHERE region_id = ? AND item_id = ?", region.id, thing.itemId)) continue;
      const spot = take();
      if (!spot) break;
      run(
        `INSERT INTO props (id, region_id, x, y, name, fact, replies, item_id, layer)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'normal')`,
        nid(),
        region.id,
        spot[0],
        spot[1],
        thing.name,
        thing.reply,
        JSON.stringify([thing.reply]),
        thing.itemId,
      );
    }
    run("UPDATE regions SET tiles = ? WHERE id = ?", stringifyGrid(tiles), region.id);
  }
}

async function ensureKindsFor(world: WorldRow): Promise<void> {
  const brief = briefFromWorld(world);
  await ensureKinds(world.id, brief, world.pitch);
}

function briefFromWorld(world: WorldRow): Brief {
  let truths: string[] = [];
  try {
    const parsed = JSON.parse(world.truths) as unknown;
    if (Array.isArray(parsed)) truths = parsed.map((item) => text(item, "")).filter(Boolean);
  } catch {
    truths = [];
  }
  return {
    name: world.name,
    tone: world.tone,
    truths,
    taboos: [],
    width: 10,
    height: 8,
    palette: paletteFromJson(get<{ palette_json: string }>("SELECT palette_json FROM worlds WHERE id = ?", world.id)?.palette_json),
  };
}

async function designateGuide(world: WorldRow, region: RegionRow, tiles: string[][]): Promise<void> {
  const current = get<{ guide_id: string }>("SELECT guide_id FROM worlds WHERE id = ?", world.id)?.guide_id ?? "";
  if (current) {
    world.guide_id = current;
    return;
  }
  let npc = get<{ id: string; name: string }>(
    "SELECT id, name FROM npcs WHERE region_id = ? ORDER BY shop ASC, rowid LIMIT 1",
    region.id,
  );
  if (!npc) {
    const names = await nameBatch(worldContext(world, [region.name, world.name]), [{ kind: "person", hint: t("hint.guideWait", { place: region.name }) }]);
    const name = (names[0] || "").slice(0, 32);
    if (!name) return;
    const spots = sideSpots(tiles);
    const used = new Set(
      [
        ...all<{ x: number; y: number }>("SELECT x, y FROM npcs WHERE region_id = ?", region.id),
        ...all<{ x: number; y: number }>("SELECT x, y FROM props WHERE region_id = ?", region.id),
        ...all<{ x: number; y: number }>("SELECT x, y FROM monsters WHERE region_id = ?", region.id),
      ].map((cell) => `${cell.x},${cell.y}`),
    );
    const spot = spots.find((cell) => !used.has(`${cell[0]},${cell[1]}`)) ?? [Math.floor((tiles[0]?.length ?? 2) / 2), Math.floor(tiles.length / 2)];
    const id = nid();
    run(
      `INSERT INTO npcs (id, region_id, x, y, name, role, voice, cares, never, public_line, shop, stock, sex, age, look)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, '[]', ?, ?, '')`,
      id,
      region.id,
      spot[0],
      spot[1],
      name,
      t("npc.guide"),
      t("npc.voice"),
      t("npc.cares"),
      t("npc.never"),
      offlineBody(id).sex,
      offlineBody(id).age,
    );
    npc = { id, name };
  }
  run("UPDATE worlds SET guide_id = ? WHERE id = ?", npc.id, world.id);
  world.guide_id = npc.id;
}

function spawnBesideGuide(worldId: string, regionId: string, width: number, height: number): [number, number] {
  const guideId = get<{ guide_id: string }>("SELECT guide_id FROM worlds WHERE id = ?", worldId)?.guide_id ?? "";
  const guide = guideId ? get<{ x: number; y: number }>("SELECT x, y FROM npcs WHERE id = ?", guideId) : undefined;
  const tiles = parseTiles(regionId);
  const cx = Math.floor(width / 2);
  const cy = Math.floor(height / 2);
  if (!guide) return [cx, cy];
  const near: Array<[number, number]> = [
    [guide.x + 1, guide.y],
    [guide.x - 1, guide.y],
    [guide.x, guide.y + 1],
    [guide.x, guide.y - 1],
  ];
  for (const [x, y] of near) {
    if (y < 0 || x < 0 || y >= tiles.length || x >= (tiles[0]?.length ?? 0)) continue;
    if (tiles[y]?.[x] === "+") continue;
    const busy = get<{ id: string }>("SELECT id FROM npcs WHERE region_id = ? AND x = ? AND y = ?", regionId, x, y);
    if (busy) continue;
    return [x, y];
  }
  return [cx, cy];
}

function parseTiles(regionId: string): string[][] {
  const tiles = get<{ tiles: string }>("SELECT tiles FROM regions WHERE id = ?", regionId)?.tiles ?? "";
  return tiles ? parseGrid(tiles) : [];
}

function rewardItem(worldId: string, exceptId: string): string | null {
  const row = get<{ id: string }>(
    "SELECT id FROM items WHERE world_id = ? AND kind = 'food' AND id != ? LIMIT 1",
    worldId,
    exceptId,
  );
  return row?.id ?? null;
}

function starterHere(worldId: string, region: { x: number; y: number }): boolean {
  const start = startSpot(worldId);
  return Boolean(start && firstWorldOf(worldId) && start.x === region.x && start.y === region.y);
}

function softenStarter(mob: Mob, index: number): void {
  const row = STARTER_NORMAL[index % STARTER_NORMAL.length] ?? STARTER_NORMAL[0];
  if (!row) return;
  mob.hp = row.hp;
  mob.dmg = row.dmg;
  mob.goldMin = row.goldMin;
  mob.goldMax = row.goldMax;
  mob.maxMp = 0;
  mob.skillAName = "";
  mob.skillAEffect = "";
  mob.skillACost = 0;
  mob.chargeName = "";
}

export function refreshTownRare(regionId: string): void {
  const region = get<{ id: string; world_id: string; biome: string; x: number; y: number }>(
    "SELECT id, world_id, biome, x, y FROM regions WHERE id = ?",
    regionId,
  );
  if (!region || region.biome !== "town") return;
  const shops = all<{ id: string; stock: string; stock_roll: number }>(
    "SELECT id, stock, stock_roll FROM npcs WHERE region_id = ? AND shop = 1",
    region.id,
  );
  const rare = get<{ id: string; name: string; kind: string; price: number }>(
    "SELECT id, name, kind, price FROM items WHERE world_id = ? AND note = 'rare-shop' LIMIT 1",
    region.world_id,
  );
  const scaled = worldScaled(region.world_id);
  const gold = player()?.gold ?? (scaled ? 20 : 6);
  for (const shop of shops) {
    if ((shop.stock_roll || 0) === 0) {
      run("UPDATE npcs SET stock_roll = 1 WHERE id = ?", shop.id);
      continue;
    }
    const roll = (shop.stock_roll || 0) + 1;
    let rows: Array<{ id: string; name: string; kind: string; price: number }> = [];
    try {
      rows = JSON.parse(shop.stock) as Array<{ id: string; name: string; kind: string; price: number }>;
    } catch {
      rows = [];
    }
    const plain = rows.filter((row) => row.id !== rare?.id);
    if (rare && hashSeed(`${shop.id}:${roll}`) % 12 === 0) {
      plain.push({
        id: rare.id,
        name: rare.name,
        kind: rare.kind,
        price: quotePrice(shelfFloor(rare.kind, rare.price, scaled), gold, scaled),
      });
    }
    run("UPDATE npcs SET stock = ?, stock_roll = ? WHERE id = ?", JSON.stringify(plain), roll, shop.id);
  }
}

function shopStock(worldId: string, region?: { id?: string; x: number; y: number; biome?: string }): { stock: string; hold: number } {
  const who = player();
  const scaled = worldScaled(worldId);
  const gold = who ? who.gold : scaled ? 20 : 6;
  const start = startSpot(worldId);
  const starter = Boolean(region && start && firstWorldOf(worldId) && start.x === region.x && start.y === region.y);
  const items = all<{ id: string; name: string; kind: string; price: number; note: string }>(
    `SELECT id, name, kind, price, note FROM items
     WHERE world_id = ? AND kind IN ('weapon', 'armor', 'trinket', 'food', 'trade')
       AND (note = '' OR note = 'rare-shop' OR note = 'tutorial-buy')
     ORDER BY CASE WHEN note = 'tutorial-buy' THEN 0 WHEN price > 0 THEN 1 ELSE 2 END,
       CASE kind WHEN 'weapon' THEN 0 WHEN 'armor' THEN 1 WHEN 'trinket' THEN 2 WHEN 'food' THEN 3 ELSE 4 END`,
    worldId,
  );
  const rare = items.find((item) => item.note === "rare-shop");
  const shelf = items
    .filter((item) => (starter || item.note !== "tutorial-buy") && item.note !== "rare-shop")
    .slice(0, 6);
  const priced = shelf.map((item) => ({
    id: item.id,
    name: item.name,
    kind: item.kind,
    price: quotePrice(shelfFloor(item.kind, item.price, scaled), gold, scaled),
  }));
  if (region?.biome === "town" && region.id && rare && hashSeed(`${region.id}:0`) % 12 === 0) {
    priced.push({
      id: rare.id,
      name: rare.name,
      kind: rare.kind,
      price: quotePrice(shelfFloor(rare.kind, rare.price, scaled), gold, scaled),
    });
  }
  return { stock: JSON.stringify(priced), hold: gold <= 0 ? 1 : 0 };
}

function reservedPeople(worldId: string, region: RegionRow): Array<{ id: string; name: string }> {
  const fromThreads = all<{ reserved_npc: string; target_name: string }>(
    "SELECT reserved_npc, target_name FROM threads WHERE world_id = ? AND at_x = ? AND at_y = ? AND reserved_npc != ''",
    worldId,
    region.x,
    region.y,
  );
  const fromSteps = all<{ reserved_npc: string; target_name: string }>(
    `SELECT chain_steps.reserved_npc AS reserved_npc, chain_steps.target_name AS target_name
     FROM chain_steps JOIN chains ON chains.id = chain_steps.chain_id
     WHERE chain_steps.reserved_npc != '' AND chain_steps.at_x = ? AND chain_steps.at_y = ?
       AND (chains.world_id = ? OR chains.dest_world = ?)`,
    region.x,
    region.y,
    worldId,
    worldId,
  );
  const seen = new Set<string>();
  return [...fromThreads, ...fromSteps]
    .filter((row) => row.reserved_npc && row.target_name)
    .filter((row) => {
      if (seen.has(row.reserved_npc)) return false;
      seen.add(row.reserved_npc);
      return true;
    })
    .map((row) => ({ id: row.reserved_npc, name: row.target_name }))
    .filter((row) => !get<{ id: string }>("SELECT id FROM npcs WHERE id = ?", row.id));
}

function addRule(npcId: string, when: string, ref: string, effect: string, line: string): void {
  if (!WHEN.has(when) || !ref) return;
  if (effect !== "angry" && effect !== "shop_closed") return;
  const exists = get<{ id: string }>(
    "SELECT id FROM npc_rules WHERE npc_id = ? AND when_kind = ? AND when_ref = ?",
    npcId,
    when,
    ref,
  );
  if (exists) return;
  run(
    "INSERT INTO npc_rules (id, npc_id, when_kind, when_ref, effect, extra_line) VALUES (?, ?, ?, ?, ?, ?)",
    nid(),
    npcId,
    when,
    ref,
    effect,
    line.slice(0, 40),
  );
}

function remember(npcId: string, line: string): void {
  const exists = get<{ id: string }>("SELECT id FROM npc_memories WHERE npc_id = ? AND text = ?", npcId, line);
  if (exists) return;
  run("INSERT INTO npc_memories (id, npc_id, text, step) VALUES (?, ?, ?, ?)", nid(), npcId, line, player()?.steps ?? 0);
}

function resolveRef(worldId: string, ref: string): string {
  const clean = ref.trim();
  if (!clean) return "";
  const npc = get<{ id: string }>(
    `SELECT npcs.id AS id FROM npcs JOIN regions ON regions.id = npcs.region_id
     WHERE regions.world_id = ? AND (npcs.id = ? OR npcs.name = ?)`,
    worldId,
    clean,
    clean,
  );
  if (npc) return npc.id;
  const item = get<{ id: string }>("SELECT id FROM items WHERE world_id = ? AND (id = ? OR name = ?)", worldId, clean, clean);
  return item?.id ?? "";
}

function person(id: string, name: string, publicLine: string, link?: Tie, role = "", form: "person" | "pet" = "person", mark = ""): Person {
  return {
    id,
    name,
    role,
    voice: t("npc.voice"),
    cares: link?.bond || t("npc.cares"),
    never: t("npc.never"),
    publicLine,
    shop: false,
    form,
    link,
    relations: [],
    rules: [],
    sex: "",
    age: "",
    look: "",
    mark,
  };
}

function bondedPeople(raw: string, region: RegionRow): Person[] {
  const people: Person[] = [];
  for (const bond of parseBonds(raw)) {
    for (const side of [bond.a, bond.b]) {
      if (side.form === "thing" || side.x !== region.x || side.y !== region.y) continue;
      const other = side === bond.a ? bond.b : bond.a;
      const tie = other.form === "thing" ? undefined : { id: other.id, name: other.name, bond: bond.bond, wronged: bond.wronged, cares: bond.cares };
      const who = person(side.id, side.name, speak(bond.say, other.name), tie, side.role, side.form === "pet" ? "pet" : "person", bond.mark || "");
      const owner = side === bond.a;
      who.relations = [{
        id: other.id,
        of: other.form === "thing" ? "item" : "npc",
        bond: bond.bond,
        cares: owner ? bond.cares : false,
        theirCare: owner ? false : bond.cares,
      }];
      if (other.form === "thing" && bond.cares) {
        who.rules.push({ when: "has_item", ref: other.id, effect: "angry", line: speak(bond.wronged, other.name) });
      }
      people.push(who);
    }
  }
  return people;
}

function thingsAt(raw: string, region: RegionRow): Array<{ name: string; reply: string; itemId: string }> {
  return parseBonds(raw)
    .filter((bond) => bond.b.form === "thing" && bond.b.x === region.x && bond.b.y === region.y)
    .map((bond) => ({
      itemId: bond.b.id,
      name: bond.b.name,
      reply: t("bond.note", { name: bond.a.name, bond: bond.bond }).slice(0, 80),
    }));
}

function upsetIfWronged(npcId: string): boolean {
  const row = get<{ relations: string }>("SELECT relations FROM npcs WHERE id = ?", npcId);
  return readRelations(row?.relations).some((rel) => rel.of === "npc" && rel.theirCare);
}

function normalizeRule(value: unknown): Person["rules"][number] | null {
  if (!value || typeof value !== "object") return null;
  const row = value as { when?: unknown; ref?: unknown; effect?: unknown; line?: unknown };
  const when = mapWhen(text(row.when, ""));
  const effect = text(row.effect, "");
  const mapped = effect === "生气" ? "angry" : effect === "关铺" ? "shop_closed" : effect;
  if (!WHEN.has(when)) return null;
  if (mapped !== "angry" && mapped !== "shop_closed") return null;
  return { when, ref: text(row.ref, ""), effect: mapped, line: text(row.line, "") };
}

function mapWhen(value: string): string {
  if (value.includes("仇")) return "enemy_of";
  if (value.includes("持有") || value === "has_item") return "has_item";
  if (value.includes("锁") || value === "lock_open") return "lock_open";
  if (value.includes("任务") || value === "quest_done") return "quest_done";
  if (value.includes("打倒") || value === "monster_dead") return "monster_dead";
  return value;
}

function sideSpots(tiles: string[][]): Array<[number, number]> {
  const height = tiles.length;
  const width = tiles[0]?.length ?? 0;
  const midX = Math.floor(width / 2);
  const midY = Math.floor(height / 2);
  const spots: Array<[number, number]> = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x === midX || y === midY) continue;
      if (tiles[y][x] === "+") continue;
      spots.push([x, y]);
    }
  }
  return spots;
}

function shuffle<T>(list: T[], rng: () => number): T[] {
  const copy = [...list];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(rng() * (index + 1));
    const current = copy[index];
    copy[index] = copy[swap];
    copy[swap] = current;
  }
  return copy;
}

function flatten(grid: Biome[][]): Cell[] {
  const cells: Cell[] = [];
  for (let y = 0; y < grid.length; y += 1) {
    for (let x = 0; x < grid[y].length; x += 1) cells.push({ x, y, biome: grid[y][x] });
  }
  return cells;
}

function byCoord(a: Cell, b: Cell): number {
  return a.y - b.y || a.x - b.x;
}

function parseBonds(raw: string): Bond[] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw) as unknown;
    if (!Array.isArray(data)) return [];
    return data.filter((row): row is Bond => {
      if (!row || typeof row !== "object") return false;
      const bond = row as Bond;
      return Boolean(bond.bond && bond.a?.id && bond.b?.id);
    });
  } catch {
    return [];
  }
}

function speak(template: string, other: string): string {
  const raw = template.includes("{other}")
    ? template.replaceAll("{other}", other)
    : template.includes(other)
      ? template
      : `${template}${other}`;
  return raw.slice(0, 40);
}

function briefContext(pitch: string, brief: Brief, avoid: string[] = []): NameContext {
  return { pitch, tone: brief.tone, truths: brief.truths, avoid };
}

function worldContext(world: WorldRow, avoid: string[] = []): NameContext {
  let truths: string[] = [];
  try {
    const parsed = JSON.parse(world.truths) as unknown;
    if (Array.isArray(parsed)) truths = parsed.map((item) => text(item, "")).filter(Boolean);
  } catch {
    truths = [];
  }
  return { pitch: world.pitch, tone: world.tone, truths, avoid };
}

function regionName(worldId: string, x: number, y: number): string {
  return get<{ name: string }>("SELECT name FROM regions WHERE world_id = ? AND x = ? AND y = ?", worldId, x, y)?.name || t("brief.there");
}

function regionIdAt(worldId: string, x: number, y: number): string {
  return get<{ id: string }>("SELECT id FROM regions WHERE world_id = ? AND x = ? AND y = ?", worldId, x, y)?.id ?? "";
}

function nameOfNpc(id: string): string {
  return get<{ name: string }>("SELECT name FROM npcs WHERE id = ?", id)?.name ?? "";
}

function stringList(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback;
  const rows = value.map((item) => text(item, "")).filter(Boolean);
  return rows.length ? rows : fallback;
}

function arrayOf(data: unknown, key: string): unknown[] {
  if (!data || typeof data !== "object") return [];
  const value = (data as Record<string, unknown>)[key];
  return Array.isArray(value) ? value : [];
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const number = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

type KindRow = {
  id: string;
  slot: number;
  size: string;
  name: string;
  hp: number;
  dmg: number;
  gold_min: number;
  gold_max: number;
  skill_name: string;
  skill_effect: string;
  skill_cost: number;
  charge_name: string;
  temperament: string;
};

function blankMob(partial: Partial<Mob> & Pick<Mob, "name" | "hp" | "dmg" | "respawn" | "loot">): Mob {
  return {
    verb: "扑",
    goldMin: 8,
    goldMax: 16,
    maxMp: 0,
    skillAName: "",
    skillAEffect: "",
    skillACost: 0,
    skillBName: "",
    skillBEffect: "",
    skillBCost: 0,
    chargeName: "",
    temperament: "",
    kindId: "",
    ...partial,
  };
}

function mobFromKind(kind: KindRow, biome: string, loot: string): Mob {
  const effect = isEffect(kind.skill_effect) ? kind.skill_effect : "";
  return blankMob({
    name: kind.name,
    hp: kind.hp,
    dmg: kind.dmg,
    respawn: biome === "wild" ? 36 : 60,
    loot,
    goldMin: kind.gold_min,
    goldMax: kind.gold_max,
    maxMp: kind.size === "large" ? 100 : 0,
    skillAName: kind.skill_name,
    skillAEffect: effect,
    skillACost: effect ? kind.skill_cost || effectCost(effect) : 0,
    chargeName: kind.charge_name,
    temperament: kind.temperament,
    kindId: kind.id,
  });
}

async function writeKit(worldId: string, brief: Brief, pitch: string): Promise<void> {
  const effects = await askEffects(pitch, brief.tone, hashSeed(`${worldId}:kit`), 2);
  const first = effects[0] ?? "heavy";
  const second = effects[1] ?? "guard";
  const names = await nameBatch(briefContext(pitch, brief), [
    { kind: "skill", hint: effectHint(first) },
    { kind: "skill", hint: effectHint(second) },
    { kind: "skill", hint: effectHint("charge") },
  ]);
  run(
    `UPDATE worlds SET skill_a_name = ?, skill_a_effect = ?, skill_a_cost = ?,
      skill_b_name = ?, skill_b_effect = ?, skill_b_cost = ?, charge_name = ? WHERE id = ?`,
    names[0] ?? "",
    first,
    effectCost(first),
    names[1] ?? "",
    second,
    effectCost(second),
    names[2] ?? "",
    worldId,
  );
}

async function ensureKinds(worldId: string, brief: Brief, pitch: string): Promise<void> {
  const have = get<{ n: number }>("SELECT COUNT(*) AS n FROM monster_kinds WHERE world_id = ?", worldId);
  if ((have?.n ?? 0) >= 4) return;
  const pack = ratedOf(worldId);
  const world = get<WorldRow>("SELECT id, name, tone, truths, kin_json, pitch, guide_id, hero_name FROM worlds WHERE id = ?", worldId);
  if (!world) return;
  const priorLarge = priorKind("large", 0);
  const seeded = offlineEffects(hashSeed(`${worldId}:large`), 1)[0] ?? "heavy";
  const largeEffect = isEffect(priorLarge?.skill_effect ?? "") ? (priorLarge?.skill_effect as Effect) : ((await askEffects(pitch, brief.tone, hashSeed(`${worldId}:large`), 1))[0] ?? seeded);
  const names = await nameBatch(briefContext(pitch, brief), [
    { kind: "monster", hint: t("hint.mob") },
    { kind: "monster", hint: t("hint.mob2") },
    { kind: "monster", hint: t("hint.mob3") },
    { kind: "monster", hint: t("hint.mobLarge") },
    { kind: "skill", hint: effectHint(largeEffect) },
    { kind: "skill", hint: effectHint("charge") },
  ]);
  const largeName = (names[3] || "").slice(0, 32);
  const temper = largeName ? await temperamentOf(world, largeName) : "";
  NORMAL_KINDS.forEach((row, slot) => {
    const name = (names[slot] || "").slice(0, 32);
    if (!name) return;
    const already = get<{ id: string }>("SELECT id FROM monster_kinds WHERE world_id = ? AND size = 'normal' AND slot = ?", worldId, slot);
    if (already) return;
    const prior = priorKind("normal", slot);
    run(
      `INSERT INTO monster_kinds (id, world_id, slot, size, name, hp, dmg, gold_min, gold_max)
       VALUES (?, ?, ?, 'normal', ?, ?, ?, ?, ?)`,
      nid(),
      worldId,
      slot,
      name,
      pack.normals[slot]?.hp ?? row.hp,
      pack.normals[slot]?.dmg ?? row.dmg,
      prior?.gold_min ?? row.goldMin,
      prior?.gold_max ?? row.goldMax,
    );
  });
  if (!largeName) return;
  const alreadyLarge = get<{ id: string }>("SELECT id FROM monster_kinds WHERE world_id = ? AND size = 'large' AND slot = 0", worldId);
  if (alreadyLarge) return;
  const prior = priorKind("large", 0);
  run(
    `INSERT INTO monster_kinds (id, world_id, slot, size, name, hp, dmg, gold_min, gold_max, skill_name, skill_effect, skill_cost, charge_name, temperament)
     VALUES (?, ?, 0, 'large', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    nid(),
    worldId,
    largeName,
    pack.large.hp,
    pack.large.dmg,
    prior?.gold_min ?? LARGE_KIND.goldMin,
    prior?.gold_max ?? LARGE_KIND.goldMax,
    names[4] ?? "",
    largeEffect,
    effectCost(largeEffect),
    names[5] ?? "",
    temper,
  );
}

function ratedOf(worldId: string): Rated {
  const raw = get<{ balance_json: string }>("SELECT balance_json FROM worlds WHERE id = ?", worldId)?.balance_json ?? "";
  return packFrom(raw, hashSeed(worldId));
}

export async function mintRare(worldId: string, source: "shop" | "quest" | "boss"): Promise<string> {
  const note = `rare-${source}`;
  const existing = get<{ id: string }>("SELECT id FROM items WHERE world_id = ? AND note = ?", worldId, note);
  if (existing?.id) return existing.id;
  const world = get<WorldRow>("SELECT id, name, tone, truths, kin_json, pitch, guide_id, hero_name FROM worlds WHERE id = ?", worldId);
  if (!world) return "";
  const pack = ratedOf(worldId);
  const kind = source === "shop" ? "weapon" : source === "quest" ? "armor" : "trinket";
  const itemHint = kind === "weapon" ? t("hint.rareWeapon") : kind === "armor" ? t("hint.rareArmor") : t("hint.rareTrinket");
  const affixHint = pack.affix === "skill" ? t("hint.affixSkill") : pack.affix === "curse" ? t("hint.affixCurse") : t("hint.affixSteady");
  const named = await nameBatch(worldContext(world), [
    { kind: "item", hint: itemHint },
    { kind: "affix", hint: affixHint },
  ]);
  const name = (named[0] || "").slice(0, 32);
  const affixName = (named[1] || "").slice(0, 32);
  if (!name || !affixName) return "";
  let skillName = "";
  let skillEffect = "";
  let skillCost = 0;
  if (pack.affix === "skill") {
    const effect = offlineEffects(hashSeed(`${worldId}:affix-skill`), 1)[0] ?? "heavy";
    const skills = await nameBatch(worldContext(world, [name, affixName]), [{ kind: "skill", hint: effectHint(effect) }]);
    skillName = (skills[0] || "").slice(0, 32);
    skillEffect = effect;
    skillCost = effectCost(effect);
  }
  const power = kind === "weapon" ? (pack.weapons[0]?.power ?? 28) : kind === "armor" ? pack.armor.power : 0;
  const durability = kind === "weapon" ? (pack.weapons[0]?.durability ?? 20) : kind === "armor" ? pack.armor.durability : pack.trinket.durability;
  const trait = kind === "trinket" ? (["mp", "hit", "ward"][hashSeed(`${worldId}:rare`) % 3] ?? "mp") : "";
  const id = nid();
  run(
    `INSERT INTO items (id, world_id, name, kind, note, power, trait, durability, affix, affix_name, affix_skill_name, affix_skill_effect, affix_skill_cost, price)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    worldId,
    name,
    kind,
    note,
    power,
    trait,
    durability,
    pack.affix,
    affixName,
    skillName,
    skillEffect,
    skillCost,
    source === "shop" ? 200 : 0,
  );
  return id;
}

function priorKind(size: string, slot: number): { hp: number; dmg: number; gold_min: number; gold_max: number; skill_effect: string } | undefined {
  return get(
    "SELECT hp, dmg, gold_min, gold_max, skill_effect FROM monster_kinds WHERE size = ? AND slot = ? LIMIT 1",
    size,
    slot,
  );
}

async function askEffects(pitch: string, tone: string, seed: number, count: number): Promise<Effect[]> {
  const offline = offlineEffects(seed, count);
  const pull = async (again: boolean): Promise<Effect[]> => {
    const data = await completeJson(
      currentLang() === "en"
        ? `Pick ${count} different effects from heavy, guard, and sure. Return only JSON: {"effects":[]}. Do not invent names.`
        : `只从 heavy、guard、sure 里选 ${count} 个不同的效果。只返回 JSON：{"effects":[]}。不要起名字。`,
      currentLang() === "en"
        ? `${again ? "The last pick was not valid. Choose again.\n" : ""}World: ${pitch}\nTone: ${tone}`
        : `${again ? "上一次不合格。重新选。\n" : ""}世界观：${pitch}\n调子：${tone}`,
    );
    const raw = data && typeof data === "object" && Array.isArray((data as { effects?: unknown }).effects)
      ? (data as { effects: unknown[] }).effects
      : [];
    const picked: Effect[] = [];
    for (const value of raw) {
      const effect = typeof value === "string" ? value : "";
      if (isEffect(effect) && !picked.includes(effect)) picked.push(effect);
    }
    return picked.length === count ? picked : [];
  };
  const first = await pull(false);
  if (first.length === count) return first;
  const second = await pull(true);
  return second.length === count ? second : offline;
}

async function temperamentOf(world: WorldRow, name: string): Promise<string> {
  const data = await completeJson(
    currentLang() === "en"
      ? "Write one line about this creature's temper in a fight. Do not invent names or write damage numbers. Write in English. Return only JSON: {\"line\":\"\"}."
      : "用一句写这只东西打架时的性子。不要起新名字，不要写伤害数字。只返回 JSON：{\"line\":\"\"}。",
    currentLang() === "en" ? `World: ${world.pitch}\nTone: ${world.tone}\nIt is called: ${name}` : `世界观：${world.pitch}\n调子：${world.tone}\n它叫：${name}`,
  );
  const line = data && typeof data === "object" ? text((data as { line?: unknown }).line, "") : "";
  return (line || world.tone || t("temper.default")).slice(0, 80);
}

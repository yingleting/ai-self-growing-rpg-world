import { completeJsonSoft, isLlmHardError, llmReady } from "./llm.ts";
import { all, get, run } from "./db.ts";
import { createWorld, dropWorld, generateRegion, mintRare, placePlayer, refreshTownRare } from "./worldgen.ts";
import { liveBrief, questSay, type QuestRow } from "./quest.ts";
import { advanceChain, bindCrossWorld, bindDestSteps, offerChainQuests, pulseSave, reviveQuestTargets, reviveRegion, settleCrossWalk, startSpot } from "./chain.ts";
import { withDismissed } from "./hints.ts";
import { clearPlayNote, setArrive, setPlayNote } from "./note.ts";
import { modelStats } from "./progress.ts";
import { readRelations } from "./persona.ts";
import {
  blankMask,
  floorChar,
  hashSeed,
  mapRow,
  mulberry32,
  oppositeEdge,
  parseGrid,
  revealMask,
  stringifyGrid,
  type Biome,
} from "./mapgen.ts";
import { CHARGE_GAIN, damageFactor, effectCost, hitChance, isEffect, type Effect } from "./moves.ts";
import { addItem, counts, effectiveMaxMp, gearOf, hasItem, journal, nid, player, priceOf, quotePrice, shelfFloor, takeItem, text, worldScaled, wornSkill, type Player } from "./util.ts";
import { closeJob, openJob } from "./progress.ts";
import { currentLang, t } from "./i18n.ts";
import { shown } from "./shown.ts";
import { skillText } from "./skills.ts";

type Edge = "N" | "S" | "E" | "W";
type Region = {
  id: string;
  world_id: string;
  x: number;
  y: number;
  name: string;
  biome: string;
  tiles: string;
  mask: string;
  local_w: number;
  local_h: number;
};
type World = { id: string; name: string; pitch: string; width: number; height: number };
type Npc = {
  id: string;
  name: string;
  role: string;
  voice: string;
  cares: string;
  never: string;
  opinion: string;
  public_line: string;
  talk_turns: number;
  shop: number;
  stock: string;
  stock_hold: number;
  relations: string;
  sex: string;
  age: string;
  look: string;
  x: number;
  y: number;
};
type Prop = {
  id: string;
  name: string;
  fact: string;
  replies: string;
  locked_replies: string;
  open_replies: string;
  layer: string;
  key_item_id: string | null;
  loot_item_id: string | null;
  loot_taken: number;
  is_loot: number;
  item_id: string | null;
  opens_obstacle: number;
  heals: number;
  x: number;
  y: number;
};
type Mob = {
  id: string;
  name: string;
  verb: string;
  hp: number;
  max_hp: number;
  dmg: number;
  gold_min: number;
  gold_max: number;
  loot_item_id: string | null;
  respawn_steps: number;
  dead_until_step: number | null;
  key_dropped: number;
  boss: number;
  final_boss: number;
  mp: number;
  max_mp: number;
  skill_a_name: string;
  skill_a_effect: string;
  skill_a_cost: number;
  skill_b_name: string;
  skill_b_effect: string;
  skill_b_cost: number;
  charge_name: string;
  temperament: string;
  x: number;
  y: number;
};
type Quest = QuestRow;

const STEP: Record<string, [number, number, Edge]> = {
  n: [0, -1, "N"],
  s: [0, 1, "S"],
  w: [-1, 0, "W"],
  e: [1, 0, "E"],
};

export async function startGame(pitch: string): Promise<void> {
  const who = player();
  openJob();
  let worldId = "";
  try {
    worldId = await createWorld(pitch.trim() || t("pitch.default"));
    await placePlayer(worldId, who);
    await arrived();
    await beginOpening(worldId);
    const stats = modelStats();
    if (llmReady() && stats.no > 0) {
      setPlayNote(t("log.offlineNames"));
    } else {
      clearPlayNote();
    }
  } catch (error) {
    if (isLlmHardError(error)) {
      if (worldId) dropWorld(worldId);
      setPlayNote(error.message);
      return;
    }
    throw error;
  } finally {
    closeJob();
  }
}

async function beginOpening(worldId: string): Promise<void> {
  const world = get<{ parent_note: string; guide_id: string; pitch: string; tone: string; truths: string; name: string; hero_name: string }>(
    "SELECT parent_note, guide_id, pitch, tone, truths, name, hero_name FROM worlds WHERE id = ?",
    worldId,
  );
  if (!world || world.parent_note) return;
  const guide = world.guide_id ? get<Npc>("SELECT * FROM npcs WHERE id = ?", world.guide_id) : undefined;
  const who = player();
  if (!guide || !who) return;
  const relation = relationOf(worldId);
  writeGuideBond(guide, relation);
  const lines = await openingLines(worldId, world, guide, who.name || world.hero_name, relation);
  run("UPDATE player SET mode = 'talk', focus_id = ?, opened = 1 WHERE id = 1", guide.id);
  for (const line of lines) journal(line, who.steps);
}

function relationOf(worldId: string): string {
  const kinds = [t("rel.kin"), t("rel.friend"), t("rel.teacher"), t("rel.chief")];
  return kinds[hashSeed(worldId) % kinds.length] ?? t("rel.friend");
}

function writeGuideBond(guide: Npc, relation: string): void {
  run(
    "INSERT INTO npc_memories (id, npc_id, text, step) VALUES (?, ?, ?, ?)",
    nid(),
    guide.id,
    t("bond.memory", { relation }).slice(0, 80),
    player()?.steps ?? 0,
  );
}

async function openingLines(
  worldId: string,
  world: { pitch: string; tone: string; truths: string; name: string },
  guide: Npc,
  hero: string,
  relation: string,
): Promise<string[]> {
  const identity = identityFromPitch(world.pitch) || t("open.identity");
  const truths = truthsOf(world.truths);
  const first = get<QuestRow>(
    "SELECT * FROM quests WHERE chain_kind = 'main' AND chain_step = 1 AND world_id = ? LIMIT 1",
    worldId,
  );
  const hook = first ? questSay(first) : t("open.hook");
  const guideName = shown("npcs", guide.id) || guide.name;
  const heroName = hero ? shown("player", 1) || hero : "";
  const fallback = [
    t("open.who", { guide: guideName, hero: heroName ? t("say.you", { name: heroName }) : "", identity }),
    t("open.bond", { guide: guideName, relation }),
    t("open.news", { guide: guideName, truth: truths[0] || t("open.uneasy") }),
    t("open.job", { guide: guideName, hook }),
  ];
  const data = await completeJsonSoft(
    currentLang() === "en"
      ? "Write four greeting lines in this person's voice, in this order: who the other person is, how you know them, one already-true recent event, then the first small job. You may use their name. Do not accept for them, do not give items, do not invent names, and do not send them after the hardest foe yet. Write in English. Return only JSON: {\"lines\":[\"\",\"\",\"\",\"\"]}."
      : "用这个人的口气写四句见面的话，顺序固定：先说对方是谁，再说你们的关系，再说近来发生的一件已经成立的事，最后才递出眼前要办的第一步。可以叫对方的称呼。不要替对方答应，不要发东西，不要新编人名地名，不要一上来就叫人去打倒最难对付的。只返回 JSON：{\"lines\":[\"\",\"\",\"\",\"\"]}。",
    currentLang() === "en"
      ? `World: ${shown("worlds", worldId) || world.name}\nOpening: ${world.pitch}\nTone: ${world.tone}\nAlready true: ${truths.join("; ") || "none"}\nSpeaker: ${guideName}, ${guide.role}\nOther name: ${heroName || "you"}\nOther identity: ${identity}\nRelation: ${relation}\nFirst step: ${hook}\nDraft: ${fallback.join(" / ")}`
      : `世界：${shown("worlds", worldId) || world.name}\n开局话：${world.pitch}\n调子：${world.tone}\n已经成立：${truths.join("；") || "没有"}\n说话的人：${guideName}，${guide.role}\n对方称呼：${heroName || "你"}\n对方身份：${identity}\n关系：${relation}\n第一步：${hook}\n底稿：${fallback.join(" / ")}`,
  );
  const raw = data && typeof data === "object" && Array.isArray((data as { lines?: unknown }).lines) ? (data as { lines: unknown[] }).lines : [];
  const lines = raw.map((line) => text(line, "")).filter(Boolean).slice(0, 4);
  const prefix = currentLang() === "en" ? `${guideName}: ` : `${guideName}：`;
  const used = lines.length === 4 ? lines : fallback.map((line) => line.replace(prefix, "").replace(`${guideName}：`, "").replace(`${guideName}: `, ""));
  return used.map((line, index) => `${prefix}${line.replace(new RegExp(`^${guideName}[：:]\\s*`), "").slice(0, index === 3 ? 160 : 80)}`);
}

function identityFromPitch(pitch: string): string {
  const match = pitch.match(/(?:我是|身为|作为|I am|I'm|as an?)\s*([^，。！？、\s.]{1,16})/i);
  const word = match?.[1]?.trim() ?? "";
  if (!word || /[0-9]/.test(word)) return "";
  return word;
}

function truthsOf(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return parsed.map((item) => text(item, "")).filter(Boolean);
  } catch {
    return [];
  }
  return [];
}

function dismissHint(id: string): void {
  const who = player();
  if (!who) return;
  run("UPDATE player SET hints = ? WHERE id = 1", withDismissed(who, id));
}

function resetHints(): void {
  run("UPDATE player SET hints = '[]', hints_on = 1 WHERE id = 1");
}

// 走路只认四向。走出小地图换区域，走出世界边缘才开新世界或沿旧缝回去。
export async function move(dir: string): Promise<void> {
  const who = mustPlayer();
  if (!who) return;
  if (who.mode === "combat") {
    journal(t("log.fightStill"), who.steps);
    return;
  }
  const step = STEP[dir];
  if (!step) return;
  const region = here();
  const world = worldOf(who.world_id!);
  if (!region || !world) return;
  const nx = who.x + step[0];
  const ny = who.y + step[1];
  const tiles = parseGrid(region.tiles);
  if (ny < 0 || nx < 0 || ny >= tiles.length || nx >= (tiles[0]?.length ?? 0)) {
    await leave(step[2]);
    return;
  }
  if (tiles[ny]?.[nx] === "+") {
    journal(t("log.blocked"), who.steps);
    return;
  }
  const mob = monsterAt(region.id, nx, ny, who.steps);
  if (mob) {
    if (mob.final_boss && !hasFinalKey(who.world_id)) {
      journal(t("log.locked"), who.steps);
      return;
    }
    if (worldScaled(who.world_id)) {
      const max = effectiveMaxMp({ ...who, max_mp: who.max_mp > 0 ? who.max_mp : 100 });
      run("UPDATE player SET mode = 'combat', focus_id = ?, mp = ?, last_fight = '' WHERE id = 1", mob.id, max);
      run("UPDATE monsters SET mp = max_mp WHERE id = ?", mob.id);
    } else {
      run("UPDATE player SET mode = 'combat', focus_id = ? WHERE id = 1", mob.id);
    }
    journal(t("log.engage", { name: shown("monsters", mob.id) || mob.name, verb: currentLang() === "en" ? t("verb.lunge") : mob.verb }), who.steps);
    await mark("fight");
    return;
  }
  run("UPDATE player SET x = ?, y = ?, steps = steps + 1, mode = 'explore', focus_id = NULL WHERE id = 1", nx, ny);
  reveal();
  const stepped = player();
  if (!stepped) return;
  const npc = npcAt(region.id, nx, ny);
  if (npc) {
    run("UPDATE player SET mode = 'talk', focus_id = ? WHERE id = 1", npc.id);
    journal(await greeting(npc, stepped.world_id), stepped.steps);
    const seen = seenLine(npc);
    if (seen) journal(seen, stepped.steps);
    speakOffered(npc.id, stepped.steps);
    return;
  }
  const prop = propAt(region.id, nx, ny);
  if (prop && propUseful(prop)) await touchProp(prop, stepped);
}

// 对话由代码先把身份、经历和已知的事拼好，模型只写这一句回答。
// 没接上模型就沉默，不往经历里加字。满 6 轮再另收一次看法。
export async function talk(saying: string): Promise<void> {
  const who = mustPlayer();
  if (!who?.focus_id || who.mode !== "talk") return;
  const npc = get<Npc>("SELECT * FROM npcs WHERE id = ?", who.focus_id);
  if (!npc) return;
  const line = saying.trim();
  if (!line) return;
  journal(t("log.you", { line }), who.steps);
  const answer = await askNpc(npc, who, line);
  if (!answer) {
    journal(await silenceLine(npc, who.world_id), who.steps);
    return;
  }
  journal(`${shown("npcs", npc.id) || npc.name}${currentLang() === "en" ? ": " : "："}${answer.say}`, who.steps);
  keepLine(npc.id, t("speaker.you"), line, who.steps);
  keepLine(npc.id, shown("npcs", npc.id) || npc.name, answer.say, who.steps);
  if (answer.memory) {
    run(
      "INSERT INTO npc_memories (id, npc_id, text, step) VALUES (?, ?, ?, ?)",
      nid(),
      npc.id,
      answer.memory.slice(0, 80),
      who.steps,
    );
  }
  run("UPDATE npcs SET talk_turns = talk_turns + 1 WHERE id = ?", npc.id);
  const turns = npc.talk_turns + 1;
  if (turns % 6 === 0) await reflect(npc, who);
  progressTalk(npc.id);
  event(here()?.id, t("log.talked", { name: shown("npcs", npc.id) || npc.name }));
  await mark("talk");
}

export async function act(action: string): Promise<void> {
  const who = mustPlayer();
  if (!who) return;
  if (action.startsWith("wear:")) return wear(action.slice(5));
  if (action.startsWith("unwear:")) return unwear(action.slice(7));
  if (isFightAction(action) && worldScaled(who.world_id) && who.mode === "combat") return exchange(action);
  if (action === "attack") return attack();
  if (action === "food") return eat();
  if (action === "flee") return flee();
  if (action.startsWith("buy:")) return buy(action.slice(4));
  if (action === "exchange") return exchangeTokens();
  if (action.startsWith("sell:")) return sell(action.slice(5));
  if (action.startsWith("accept:")) return await acceptQuest(action.slice(7));
  if (action.startsWith("turnin:")) return await turnIn(action.slice(7));
  if (action.startsWith("betray:")) return betray(action.slice(7));
  if (action.startsWith("forget:")) forget(action.slice(7));
  if (action.startsWith("hint:")) return dismissHint(action.slice(5));
  if (action === "hints:reset") return resetHints();
}

async function leave(edge: Edge): Promise<void> {
  const who = player();
  const region = here();
  const world = who?.world_id ? worldOf(who.world_id) : undefined;
  if (!who || !region || !world) return;
  let nx = who.rx;
  let ny = who.ry;
  if (edge === "E") nx += 1;
  if (edge === "W") nx -= 1;
  if (edge === "S") ny += 1;
  if (edge === "N") ny -= 1;
  await writeSighting(region.id);
  spread(world.id, who.rx, who.ry);
  if (nx < 0 || ny < 0 || nx >= world.width || ny >= world.height) {
    await cross(edge, who, world, region);
    return;
  }
  try {
    await generateRegion(world.id, nx, ny);
  } catch (error) {
    if (isLlmHardError(error)) {
      setPlayNote(error.message);
      return;
    }
    throw error;
  }
  const dest = get<{ name: string; generated: number }>(
    "SELECT name, generated FROM regions WHERE world_id = ? AND x = ? AND y = ?",
    world.id,
    nx,
    ny,
  );
  await land(world.id, nx, ny, oppositeEdge(edge), edge === "E" || edge === "W" ? who.y : who.x, region.local_w, region.local_h);
  const arrivedName = get<{ name: string }>("SELECT name FROM regions WHERE world_id = ? AND x = ? AND y = ?", world.id, nx, ny)?.name;
  setArrive(arrivedName ? t("log.arrive", { name: arrivedName }) : dest?.name ? t("log.arrive", { name: dest.name }) : t("log.arriveCell"));
  clearPlayNote();
}

async function cross(edge: Edge, who: Player, world: World, region: Region): Promise<void> {
  openJob();
  let created = false;
  let destId = "";
  try {
    const seam = get<{ a_world: string; a_edge: string; b_world: string; b_edge: string }>(
      "SELECT a_world, a_edge, b_world, b_edge FROM seams WHERE (a_world = ? AND a_edge = ?) OR (b_world = ? AND b_edge = ?)",
      world.id,
      edge,
      world.id,
      edge,
    );
    let landEdge: Edge = oppositeEdge(edge);
    if (seam && seam.a_world === world.id && seam.a_edge === edge) {
      destId = seam.b_world;
      landEdge = seam.b_edge as Edge;
    } else if (seam && seam.b_world === world.id && seam.b_edge === edge) {
      destId = seam.a_world;
      landEdge = seam.a_edge as Edge;
    } else {
      destId = await createWorld(t("cross.pitch", { pitch: world.pitch, name: shown("worlds", world.id) || world.name }), borderNote(world, edge));
      created = true;
      run("INSERT INTO seams (id, a_world, a_edge, b_world, b_edge) VALUES (?, ?, ?, ?, ?)", nid(), world.id, edge, destId, landEdge);
    }
    const dest = worldOf(destId);
    if (!dest) return;
    const rx = landEdge === "W" ? 0 : landEdge === "E" ? dest.width - 1 : mapRow(who.rx, world.width, dest.width);
    const ry = landEdge === "N" ? 0 : landEdge === "S" ? dest.height - 1 : mapRow(who.ry, world.height, dest.height);
    bindCrossWorld(world.id, edge, destId, created);
    await generateRegion(destId, rx, ry);
    bindDestSteps(destId, { x: rx, y: ry });
    run("UPDATE worlds SET sighting = ? WHERE id = ?", `${shown("regions", region.id) || region.name}${currentLang() === "en" ? ": " : "："}${sightOf(region.id)}`.slice(0, 120), world.id);
    journal(t("log.leftWorld", { name: shown("worlds", world.id) || world.name }), who.steps);
    await land(destId, rx, ry, landEdge, edge === "E" || edge === "W" ? who.y : who.x, region.local_w, region.local_h);
    await settleCrossWalk(world.id, edge);
    setArrive(created ? t("gen.crossed") : t("log.arrive", { name: shown("worlds", destId) || worldOf(destId)?.name || t("log.otherLand") }));
    await mark("cross");
    clearPlayNote();
  } catch (error) {
    if (isLlmHardError(error)) {
      if (created && destId) dropWorld(destId);
      setPlayNote(error.message);
      return;
    }
    throw error;
  } finally {
    closeJob();
  }
}

async function land(worldId: string, rx: number, ry: number, edge: Edge, along: number, fromW: number, fromH: number): Promise<void> {
  const dest = get<Region>("SELECT * FROM regions WHERE world_id = ? AND x = ? AND y = ?", worldId, rx, ry);
  const who = player();
  if (!dest || !who) return;
  const tiles = parseGrid(dest.tiles);
  const prefer = edge === "W" || edge === "E" ? mapRow(along, fromH, dest.local_h) : mapRow(along, fromW, dest.local_w);
  const [x, y] = freeEdge(dest.id, tiles, edge, prefer, who.steps);
  run(
    "UPDATE player SET world_id = ?, rx = ?, ry = ?, x = ?, y = ?, steps = steps + 1, mode = 'explore', focus_id = NULL WHERE id = 1",
    worldId,
    rx,
    ry,
    x,
    y,
  );
  takeLootHere();
  await arrived();
}

async function arrived(): Promise<void> {
  const region = here();
  const who = player();
  if (!region || !who) return;
  reveal();
  reviveRegion(region.id);
  reviveQuestTargets();
  pulseSave();
  const been = get<{ id: string }>("SELECT id FROM region_events WHERE region_id = ? AND (text LIKE '你到了%' OR text LIKE 'You reached%') LIMIT 1", region.id);
  if (!been) {
    event(region.id, t("log.arrived", { name: shown("regions", region.id) || region.name }));
    journal(t("log.arrived", { name: shown("regions", region.id) || region.name }), who.steps);
  }
  hear(region);
  applyRules(region.id, who.rx, who.ry);
  progressVisit(region.id);
  if (who.world_id) await offerChainQuests(who.world_id, region);
  refreshTownRare(region.id);
  ensureTutorialGold();
}

async function touchProp(prop: Prop, who: Player): Promise<boolean> {
  if (prop.layer === "locked" && prop.key_item_id) {
    const key = get<{ id: string; name: string }>("SELECT id, name FROM items WHERE id = ?", prop.key_item_id);
    if (!hasItem(prop.key_item_id)) {
      journal(first(prop.locked_replies, prop.fact || (key?.name ? t("log.lockNeed", { name: shown("items", key.id) || key.name }) : "")), who.steps);
      await mark("look");
      return true;
    }
    run("UPDATE props SET layer = 'open' WHERE id = ?", prop.id);
    noteDeed("lock_open", prop.key_item_id, who);
    if (prop.opens_obstacle) clearBeside(prop.x, prop.y);
    journal(first(prop.open_replies, t("log.unlocked")), who.steps);
    event(here()?.id, t("log.opened", { name: shown("props", prop.id) || prop.name }));
  } else if (prop.heals) {
    run("UPDATE player SET hp = max_hp WHERE id = 1");
    journal(prop.name ? t("log.healed", { name: shown("props", prop.id) || prop.name }) : t("log.healedPlain"), who.steps);
    progressRest(here()?.id ?? "");
    await mark("look");
    return true;
  } else if (prop.is_loot && !prop.loot_taken && prop.loot_item_id) {
    pickup(prop);
  } else if (prop.layer !== "open") {
    journal(first(prop.replies, prop.fact || t("log.nothing")), who.steps);
    await mark("look");
    return true;
  }
  return true;
}

async function greeting(npc: Npc, worldId: string | null): Promise<string> {
  const warmth = warmthOf(npc);
  const name = shown("npcs", npc.id) || npc.name;
  const fallback =
    warmth === "cold"
      ? t("greet.cold", { name })
      : warmth === "known"
        ? t("greet.known", { name })
        : t("greet.new", { name });
  const tone = worldTone(worldId);
  const relation =
    currentLang() === "en"
      ? warmth === "cold"
        ? "cold, displeased or holding a grudge"
        : warmth === "known"
          ? "has dealt with the player, not a stranger"
          : "a stranger just met"
      : warmth === "cold"
        ? "冷淡，对玩家不高兴或记仇"
        : warmth === "known"
          ? "打过交道，不算陌生"
          : "刚见面的陌生人";
  const data = await completeJsonSoft(
    currentLang() === "en"
      ? "In this person's voice and the local tone, say one short greeting. Do not default to customer-service offers. A merchant may mention trade. Do not give items or invent names. Write in English. Return only JSON: {\"say\":\"\"}."
      : "按这个人的人设、地方调子，以及和玩家的关系，说一句见面时先开口的话。不要默认成客服式「有什么需要我帮忙」；商人可以顺带提买卖，普通人按身份自己开口。短。不要给东西，不要新编人名地名。只返回 JSON：{\"say\":\"\"}。",
    currentLang() === "en"
      ? `${tone}\nSpeaker: ${name}, ${npc.role}. Voice: ${npc.voice}. Cares: ${npc.cares}. Never: ${npc.never}\nRelation to the player: ${relation}\nOpinion: ${npc.opinion || "none yet"}\nSells things: ${npc.shop ? "yes" : "no"}\nWould say in public: ${npc.public_line || "none"}\nLook: ${seenLine(npc) || "ordinary"}`
      : `${tone}\n说话的人：${name}，${npc.role}。口气：${npc.voice}。在意：${npc.cares}。绝不：${npc.never}\n和玩家的关系：${relation}\n看法：${npc.opinion || "还没有"}\n是否卖东西：${npc.shop ? "是" : "否"}\n会当众说：${npc.public_line || "无"}\n外貌：${seenLine(npc) || "平常"}`,
  );
  const say = data && typeof data === "object" ? text((data as { say?: unknown }).say, "") : "";
  if (!say || /给你|获得|新任务|任务完成|give you|quest complete/i.test(say)) return fallback;
  return `${name}${currentLang() === "en" ? ": " : "："}${say.slice(0, 80)}`;
}

async function silenceLine(npc: Npc, worldId: string | null): Promise<string> {
  const fallback = t("greet.silence");
  const warmth = warmthOf(npc);
  const tone = worldTone(worldId);
  const mood =
    currentLang() === "en"
      ? warmth === "cold"
        ? "cold"
        : warmth === "known"
          ? "a little familiar, still may not answer"
          : "a stranger"
      : warmth === "cold"
        ? "冷淡"
        : warmth === "known"
          ? "熟一点但仍可能不接话"
          : "陌生";
  const data = await completeJsonSoft(
    currentLang() === "en"
      ? "They did not answer. Write one short narrator observation that fits this person, tone, and relation. Do not give items. Write in English. Return only JSON: {\"line\":\"\"}."
      : "对方没接话。用旁白写一句短观察，贴合这个人、地方调子和关系。不要替对方说话太长，不要给东西。只返回 JSON：{\"line\":\"\"}。",
    currentLang() === "en"
      ? `${tone}\nOther: ${shown("npcs", npc.id) || npc.name}, ${npc.role}. Voice: ${npc.voice}. Relation: ${mood}`
      : `${tone}\n对方：${npc.name}，${npc.role}。口气：${npc.voice}。关系：${mood}`,
  );
  const line = data && typeof data === "object" ? text((data as { line?: unknown }).line, "") : "";
  if (!line || /给你|获得|新任务|任务完成|give you|quest complete/i.test(line)) return fallback;
  return line.slice(0, 80);
}

function warmthOf(npc: Npc): "cold" | "known" | "stranger" {
  if (cold(npc.id)) return "cold";
  if (npc.talk_turns > 0 || Boolean(npc.opinion?.trim())) return "known";
  return "stranger";
}

function seenLine(npc: Npc): string {
  const sex = npc.sex === "女" ? t("seen.woman") : npc.sex === "男" ? t("seen.man") : "";
  const age =
    npc.age === "少年"
      ? t("age.youth")
      : npc.age === "青年"
        ? t("age.young")
        : npc.age === "中年"
          ? t("age.mid")
          : npc.age === "年老"
            ? t("age.old")
            : npc.age || "";
  const who = currentLang() === "en" ? [age, sex].filter(Boolean).join(" ") : `${age}${sex}`;
  if (npc.look && who) return t("seen.lookWho", { who, look: npc.look });
  if (npc.look) return t("seen.look", { look: npc.look });
  if (who) return t("seen.who", { who });
  return "";
}

function cold(npcId: string): boolean {
  const angry = get<{ id: string }>(
    "SELECT id FROM npc_rules WHERE npc_id = ? AND applied = 1 AND effect = 'angry' LIMIT 1",
    npcId,
  );
  const feud = get<{ id: string }>("SELECT id FROM deeds WHERE kind = 'enemy_of' AND ref = ? LIMIT 1", npcId);
  return Boolean(angry || feud);
}

function propUseful(prop: Prop): boolean {
  if (prop.heals) return true;
  if (prop.is_loot && !prop.loot_taken && prop.loot_item_id) return true;
  if (prop.layer === "locked" || prop.key_item_id) return true;
  if (prop.item_id) return true;
  const fact = prop.fact.trim();
  return Boolean(fact && fact !== "没什么特别的。" && fact !== "没什么特别的" && fact !== "Nothing special." && fact !== "Nothing special");
}

function takeLootHere(): void {
  const who = player();
  const region = here();
  if (!who || !region) return;
  const prop = propAt(region.id, who.x, who.y);
  if (prop?.is_loot && !prop.loot_taken && prop.loot_item_id) pickup(prop);
}

function pickup(prop: Prop): void {
  if (!prop.loot_item_id) return;
  giveItem(prop.loot_item_id);
  run("UPDATE props SET loot_taken = 1 WHERE id = ?", prop.id);
  const item = get<{ id: string; name: string; kind: string }>("SELECT id, name, kind FROM items WHERE id = ?", prop.loot_item_id);
  journal(item?.name ? t("log.picked", { name: shown("items", item.id) || item.name }) : t("log.pickPlain"), player()?.steps ?? 0);
  if (item?.kind === "key") noteDeed("has_item", prop.loot_item_id, player());
}

type Swing = { kind: "attack" | Effect | "eat" | "flee" | "charge"; cost: number; label: string };
type FoeAct = "attack" | "a" | "b" | "charge";

function isFightAction(action: string): boolean {
  return action === "attack" || action === "food" || action === "flee" || action === "charge" || action.startsWith("skill:");
}

function readSwing(who: Player, action: string): Swing | null {
  if (action === "attack") return { kind: "attack", cost: 0, label: t("act.attack") };
  if (action === "food") return { kind: "eat", cost: 0, label: t("act.food") };
  if (action === "flee") return { kind: "flee", cost: 0, label: t("act.flee") };
  if (action === "charge") return who.charge_name ? { kind: "charge", cost: 0, label: shown("player", 1, "charge_name") || who.charge_name } : null;
  if (action === "skill:x") {
    const extra = wornSkill(who);
    if (!extra || !isEffect(extra.effect)) return null;
    return { kind: extra.effect, cost: extra.cost || effectCost(extra.effect), label: extra.name };
  }
  if (action !== "skill:a" && action !== "skill:b") return null;
  const name = action === "skill:a" ? shown("player", 1, "skill_a_name") || who.skill_a_name : shown("player", 1, "skill_b_name") || who.skill_b_name;
  const effect = action === "skill:a" ? who.skill_a_effect : who.skill_b_effect;
  const cost = action === "skill:a" ? who.skill_a_cost : who.skill_b_cost;
  if (!name || !isEffect(effect)) return null;
  return { kind: effect, cost, label: name };
}

function wear(itemId: string): void {
  const who = player();
  if (!who || who.mode === "combat" || !worldScaled(who.world_id)) return;
  const item = get<{ id: string; name: string; kind: string }>("SELECT id, name, kind FROM items WHERE id = ?", itemId);
  if (!item || !hasItem(item.id)) return;
  const column = item.kind === "weapon" ? "worn_weapon" : item.kind === "armor" ? "worn_armor" : item.kind === "trinket" ? "worn_trinket" : "";
  if (!column) return;
  run(`UPDATE player SET ${column} = ? WHERE id = 1`, item.id);
  journal(t("log.wore", { name: shown("items", item.id) || item.name }), who.steps);
}

function unwear(slot: string): void {
  const who = player();
  if (!who || who.mode === "combat" || !worldScaled(who.world_id)) return;
  const column = slot === "hand" ? "worn_weapon" : slot === "body" ? "worn_armor" : slot === "wear" ? "worn_trinket" : "";
  if (!column) return;
  run(`UPDATE player SET ${column} = '' WHERE id = 1`);
  journal(t("log.unwore"), who.steps);
}

function clearWorn(who: Player, itemId: string): void {
  if (who.worn_weapon === itemId) run("UPDATE player SET worn_weapon = '' WHERE id = 1");
  if (who.worn_armor === itemId) run("UPDATE player SET worn_armor = '' WHERE id = 1");
  if (who.worn_trinket === itemId) run("UPDATE player SET worn_trinket = '' WHERE id = 1");
}

function playerPower(who: Player): number {
  const weapon = gearOf(who.worn_weapon);
  let base = weapon?.kind === "weapon" && weapon.power > 0 ? weapon.power : 16;
  if (gearOf(who.worn_trinket)?.trait === "hit") base += 4;
  return base;
}

function soften(raw: number, who: Player): number {
  if (raw <= 0) return 0;
  let cut = 0;
  const armor = gearOf(who.worn_armor);
  if (armor?.kind === "armor") cut += armor.power;
  if (gearOf(who.worn_trinket)?.trait === "ward") cut += 2;
  for (const id of [who.worn_weapon, who.worn_armor, who.worn_trinket]) {
    if (gearOf(id)?.affix === "curse") cut += 6;
  }
  const left = raw - cut;
  return left > 0 ? left : 1;
}

function wearDown(who: Player): void {
  if (!worldScaled(who.world_id)) return;
  for (const id of [who.worn_weapon, who.worn_armor, who.worn_trinket]) {
    if (!id) continue;
    const item = get<{ id: string; name: string; durability: number; affix: string }>(
      "SELECT id, name, durability, affix FROM items WHERE id = ?",
      id,
    );
    if (!item || item.durability <= 0 || item.affix === "steady") continue;
    const left = item.durability - 1;
    run("UPDATE items SET durability = ? WHERE id = ?", left, id);
    if (left > 0) continue;
    const held = get<{ qty: number }>("SELECT qty FROM inventory WHERE item_id = ?", id);
    if (held) takeItem(id, held.qty);
    clearWorn(who, id);
    journal(t("log.broke", { name: shown("items", item.id) || item.name }), who.steps);
  }
}

function spendMp(cost: number): void {
  if (cost > 0) run("UPDATE player SET mp = mp - ? WHERE id = 1", cost);
}

function bite(who: Player): boolean {
  const food = get<{ id: string; name: string; heal: number }>(
    "SELECT items.id AS id, items.name AS name, items.heal AS heal FROM inventory JOIN items ON items.id = inventory.item_id WHERE items.kind = 'food' AND inventory.qty > 0 LIMIT 1",
  );
  if (!food) {
    journal(t("log.noFood"), who.steps);
    return false;
  }
  takeItem(food.id, 1);
  const gain = Math.max(0, food.heal);
  run("UPDATE player SET hp = ? WHERE id = 1", Math.min(who.max_hp, who.hp + gain));
  journal(t("log.ate", { name: shown("items", food.id) || food.name, gain }), who.steps);
  return true;
}

// 你先选定。替怪选的时候不把你这一下放进提示，两边定了再结算。
async function exchange(action: string): Promise<void> {
  const who = player();
  const mob = who?.focus_id ? get<Mob>("SELECT * FROM monsters WHERE id = ?", who.focus_id) : undefined;
  if (!who || !mob || who.mode !== "combat") return;
  const mine = readSwing(who, action);
  if (!mine) return;
  const starved = mine.cost > 0 && who.mp < mine.cost;
  if (starved) journal(t("log.noMp"), who.steps);
  const foe = mob.max_mp > 0 && (mob.skill_a_name || mob.skill_b_name) ? await chooseFoe(mob, who) : "attack";
  const notes: string[] = [];
  if (mine.kind === "flee") {
    const roll = mulberry32(hashSeed(`flee:${mob.id}:${Date.now()}`))();
    if (roll < 0.5) {
      run("UPDATE player SET mode = 'explore', focus_id = NULL, last_fight = ? WHERE id = 1", t("log.fled"));
      journal(t("log.fled"), who.steps);
      return;
    }
    journal(t("log.noFlee"), who.steps);
    notes.push(t("log.noFlee"));
  }
  if (!starved && mine.kind === "eat" && !bite(who)) return;
  if (!starved && mine.kind === "eat") notes.push(t("log.ateOnce"));
  if (!starved && (mine.kind === "attack" || mine.kind === "heavy" || mine.kind === "sure")) {
    spendMp(mine.cost);
    const killed = await hitMob(player() ?? who, mob, mine.kind, foeGuards(mob, foe), mine.kind === "attack" ? "" : mine.label);
    if (killed) {
      wearDown(who);
      run("UPDATE player SET last_fight = ? WHERE id = 1", t("log.down", { name: shown("monsters", mob.id) || mob.name }));
      return;
    }
    notes.push(mine.kind === "attack" ? t("log.struck") : t("log.used", { label: mine.label }));
  }
  if (!starved && mine.kind === "guard") {
    spendMp(mine.cost);
    const line = t("log.used", { label: mine.label });
    journal(line, who.steps);
    notes.push(line);
  }
  if (!starved && mine.kind === "charge") {
    const fresh = player() ?? who;
    const added = Math.max(0, Math.min(CHARGE_GAIN, effectiveMaxMp(fresh) - fresh.mp));
    run("UPDATE player SET mp = mp + ? WHERE id = 1", added);
    const line = t("log.chargeYou", { label: mine.label, n: added });
    journal(line, who.steps);
    notes.push(line);
  }
  const foeNote = await applyFoe(mob, foe, mine.kind === "guard" && !starved);
  if (foeNote) notes.push(foeNote);
  wearDown(who);
  run("UPDATE player SET last_fight = ? WHERE id = 1", notes.join("").slice(0, 160));
}

function foeGuards(mob: Mob, act: FoeAct): boolean {
  const effect = act === "a" ? mob.skill_a_effect : act === "b" ? mob.skill_b_effect : "";
  return effect === "guard";
}

async function chooseFoe(mob: Mob, who: Player): Promise<FoeAct> {
  const legal = legalFoe(mob);
  const offline = legal[hashSeed(`${mob.id}:${mob.hp}:${mob.mp}`) % legal.length] ?? "attack";
  const listed = legal
    .map((id) => {
      if (id === "a") return `a=${shown("monsters", mob.id, "skill_a_name") || mob.skill_a_name}`;
      if (id === "b") return `b=${shown("monsters", mob.id, "skill_b_name") || mob.skill_b_name}`;
      if (id === "charge") return `charge=${shown("monsters", mob.id, "charge_name") || mob.charge_name}`;
      return currentLang() === "en" ? "attack=plain attack" : "attack=普通攻击";
    })
    .join(currentLang() === "en" ? ", " : "、");
  const data = await completeJsonSoft(
    currentLang() === "en"
      ? "Pick one action this monster can afford. You do not know what the other side will do. Return only JSON: {\"act\":\"\"}. act must be an id from the list. Do not invent names or change damage."
      : "只替这只怪选一个它付得起的动作。你不知道对方这一下要做什么。只返回 JSON：{\"act\":\"\"}。act 必须是清单里的编号。不要起新名字，不要改伤害。",
    currentLang() === "en"
      ? `It is called ${shown("monsters", mob.id) || mob.name}. Temper: ${mob.temperament || "none"}.\nIts HP ${mob.hp}/${mob.max_hp}, MP ${mob.mp}/${mob.max_mp}.\nOther HP ${who.hp}/${who.max_hp}, MP ${who.mp}/${effectiveMaxMp(who) || who.mp}.\nLast round: ${who.last_fight || "no fight yet."}\nAffordable actions: ${listed}`
      : `它叫${mob.name}。性子：${mob.temperament || "没有"}。\n它的体力 ${mob.hp}/${mob.max_hp}，蓝 ${mob.mp}/${mob.max_mp}。\n对方体力 ${who.hp}/${who.max_hp}，蓝 ${who.mp}/${effectiveMaxMp(who) || who.mp}。\n上一回合：${who.last_fight || "还没交过手。"}\n付得起的动作：${listed}`,
  );
  const act = data && typeof data === "object" ? text((data as { act?: unknown }).act, "") : "";
  if (act === "attack" || act === "a" || act === "b" || act === "charge") {
    if (legal.includes(act)) return act;
  }
  return offline;
}

function legalFoe(mob: Mob): FoeAct[] {
  const legal: FoeAct[] = ["attack"];
  if (mob.skill_a_name && mob.mp >= mob.skill_a_cost) legal.push("a");
  if (mob.skill_b_name && mob.mp >= mob.skill_b_cost) legal.push("b");
  if (mob.charge_name) legal.push("charge");
  return legal;
}

async function hitMob(who: Player, mob: Mob, effect: "attack" | Effect, foeGuard: boolean, label: string): Promise<boolean> {
  const roll = mulberry32(hashSeed(`${mob.id}:${who.steps}:${Date.now()}:${effect}`))();
  if (roll >= hitChance(effect)) {
    journal(label ? t("log.missNamed", { label }) : t("log.miss"), who.steps);
    return false;
  }
  let dmg = Math.max(1, Math.round(playerPower(who) * damageFactor(effect)));
  if (foeGuard) dmg = Math.floor(dmg / 2);
  const left = mob.hp - dmg;
  journal(label ? t("log.hitNamed", { label, name: shown("monsters", mob.id) || mob.name }) : t("log.hit", { name: shown("monsters", mob.id) || mob.name }), who.steps);
  if (left <= 0) {
    await defeat(mob, who);
    return true;
  }
  run("UPDATE monsters SET hp = ? WHERE id = ?", left, mob.id);
  mob.hp = left;
  return false;
}

async function applyFoe(mob: Mob, act: FoeAct, playerGuard: boolean): Promise<string> {
  const who = player();
  const fresh = get<Mob>("SELECT * FROM monsters WHERE id = ?", mob.id) ?? mob;
  if (!who || who.mode !== "combat" || fresh.hp <= 0) return "";
  if (act === "charge" && fresh.charge_name) {
    const added = Math.max(0, Math.min(CHARGE_GAIN, fresh.max_mp - fresh.mp));
    run("UPDATE monsters SET mp = mp + ? WHERE id = ?", added, fresh.id);
    const line = t("log.chargeFoe", {
      name: shown("monsters", fresh.id) || fresh.name,
      label: shown("monsters", fresh.id, "charge_name") || fresh.charge_name,
      n: added,
    });
    journal(line, who.steps);
    return line;
  }
  if (act === "a" || act === "b") {
    const effect = act === "a" ? fresh.skill_a_effect : fresh.skill_b_effect;
    const name = act === "a" ? shown("monsters", fresh.id, "skill_a_name") || fresh.skill_a_name : shown("monsters", fresh.id, "skill_b_name") || fresh.skill_b_name;
    const cost = act === "a" ? fresh.skill_a_cost : fresh.skill_b_cost;
    if (isEffect(effect) && name && fresh.mp >= cost) {
      run("UPDATE monsters SET mp = mp - ? WHERE id = ?", cost, fresh.id);
      if (effect === "guard") {
        const line = t("log.foeGuard", { name: shown("monsters", fresh.id) || fresh.name, label: name });
        journal(line, who.steps);
        return line;
      }
      return foeHit(fresh, who, effect, name, playerGuard);
    }
  }
  return foeHit(fresh, who, "attack", "", playerGuard);
}

async function foeHit(mob: Mob, who: Player, effect: "attack" | Effect, name: string, playerGuard: boolean): Promise<string> {
  const roll = effect === "attack" ? 0 : mulberry32(hashSeed(`foe:${mob.id}:${who.steps}:${Date.now()}:${effect}`))();
  if (effect !== "attack" && roll >= hitChance(effect)) {
    const line = name
      ? t("log.foeMissNamed", { name: shown("monsters", mob.id) || mob.name, label: name })
      : t("log.foeMiss", { name: shown("monsters", mob.id) || mob.name });
    journal(line, who.steps);
    return line;
  }
  let raw = Math.max(1, Math.round(mob.dmg * damageFactor(effect)));
  if (playerGuard) raw = Math.floor(raw / 2);
  const dmg = soften(raw, who);
  const hp = who.hp - dmg;
  const line = name
    ? t("log.foeNamedHit", { name: shown("monsters", mob.id) || mob.name, label: name })
    : t("log.foeHit", { name: shown("monsters", mob.id) || mob.name, verb: currentLang() === "en" ? t("verb.lunge") : mob.verb });
  if (hp <= 0) {
    journal(line, who.steps);
    await die(mob, who);
    return line;
  }
  run("UPDATE player SET hp = ? WHERE id = 1", hp);
  journal(line, who.steps);
  return line;
}

async function attack(): Promise<void> {
  const who = mustPlayer();
  const mob = who?.focus_id ? get<Mob>("SELECT * FROM monsters WHERE id = ?", who.focus_id) : undefined;
  if (!who || !mob || who.mode !== "combat") return;
  const roll = mulberry32(hashSeed(`${mob.id}:${who.steps}:${Date.now()}`))();
  if (roll < 0.8) {
    const dmg = weapon() ? 4 : 2;
    const left = mob.hp - dmg;
    if (left <= 0) {
      journal(t("log.down", { name: shown("monsters", mob.id) || mob.name }), who.steps);
      await defeat(mob, who);
      return;
    }
    run("UPDATE monsters SET hp = ? WHERE id = ?", left, mob.id);
    journal(t("log.hit", { name: shown("monsters", mob.id) || mob.name }), who.steps);
  } else {
    journal(t("log.miss"), who.steps);
  }
  await strike(mob);
}

async function eat(): Promise<void> {
  const who = mustPlayer();
  const food = get<{ id: string; name: string; heal: number }>(
    "SELECT items.id AS id, items.name AS name, items.heal AS heal FROM inventory JOIN items ON items.id = inventory.item_id WHERE items.kind = 'food' AND inventory.qty > 0 LIMIT 1",
  );
  if (!who || !food) {
    journal(t("log.noFood"), who?.steps ?? 0);
    return;
  }
  takeItem(food.id, 1);
  const gain = Math.max(0, food.heal);
  const hp = Math.min(who.max_hp, who.hp + gain);
  run("UPDATE player SET hp = ? WHERE id = 1", hp);
  journal(t("log.ate", { name: shown("items", food.id) || food.name, gain }), who.steps);
  const mob = who.focus_id ? get<Mob>("SELECT * FROM monsters WHERE id = ?", who.focus_id) : undefined;
  if (who.mode === "combat" && mob) await strike(mob);
}

async function flee(): Promise<void> {
  const who = mustPlayer();
  const mob = who?.focus_id ? get<Mob>("SELECT * FROM monsters WHERE id = ?", who.focus_id) : undefined;
  if (!who || !mob) return;
  const roll = mulberry32(hashSeed(`flee:${mob.id}:${Date.now()}`))();
  if (roll < 0.5) {
    run("UPDATE player SET mode = 'explore', focus_id = NULL WHERE id = 1");
    journal(t("log.fled"), who.steps);
    return;
  }
  journal(t("log.noFlee"), who.steps);
  await strike(mob);
}

async function defeat(mob: Mob, who: Player): Promise<void> {
  const region = here();
  run("UPDATE monsters SET hp = 0 WHERE id = ?", mob.id);
  const gold = mob.gold_min + Math.floor(Math.random() * Math.max(1, mob.gold_max - mob.gold_min + 1));
  run("UPDATE player SET gold = gold + ?, mode = 'explore', focus_id = NULL WHERE id = 1", gold);
  journal(t("log.goldGot", { gold }), who.steps);
  if (!mob.boss && mob.max_mp <= 0 && who.world_id && Math.random() < 0.1) {
    const token = get<{ id: string; name: string }>("SELECT id, name FROM items WHERE world_id = ? AND note = 'token' LIMIT 1", who.world_id);
    if (token) {
      addItem(token.id, 1);
      journal(t("log.token", { n: 1, name: shown("items", token.id) || token.name }), who.steps);
    }
  }
  if (mob.loot_item_id && !mob.key_dropped && region) {
    const item = get<{ name: string }>("SELECT name FROM items WHERE id = ?", mob.loot_item_id);
    if (item?.name) {
      run(
        `INSERT INTO props (id, region_id, x, y, name, fact, replies, is_loot, loot_item_id, layer)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 'normal')`,
        nid(),
        region.id,
        mob.x,
        mob.y,
        item.name,
        t("log.dropped"),
        JSON.stringify([t("log.dropped")]),
        mob.loot_item_id,
      );
      run("UPDATE monsters SET key_dropped = 1 WHERE id = ?", mob.id);
    }
  }
  if (mob.boss && region && hashSeed(`${mob.id}:rare`) % 3 === 0) {
    const itemId = await mintRare(region.world_id, "boss");
    const dropped = itemId ? get<{ name: string }>("SELECT name FROM items WHERE id = ?", itemId) : undefined;
    const already = itemId ? get<{ id: string }>("SELECT id FROM props WHERE loot_item_id = ?", itemId) : undefined;
    if (itemId && dropped?.name && !already && !hasItem(itemId)) {
      run(
        `INSERT INTO props (id, region_id, x, y, name, fact, replies, is_loot, loot_item_id, layer)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 'normal')`,
        nid(),
        region.id,
        mob.x,
        mob.y,
        dropped.name,
        t("log.dropped"),
        JSON.stringify([t("log.dropped")]),
        itemId,
      );
    }
  }
  noteDeed("monster_dead", mob.id, who);
  event(region?.id, t("log.down", { name: shown("monsters", mob.id) || mob.name }));
  if (region) {
    const quests = all<Quest>("SELECT * FROM quests WHERE status = 'active' AND target_ref = ?", region.id);
    for (const quest of quests) {
      if (quest.template === "kill" || (quest.template === "boss" && mob.boss)) bumpQuest(quest);
    }
  }
}

async function strike(mob: Mob): Promise<void> {
  const who = player();
  if (!who) return;
  const hp = who.hp - mob.dmg;
  if (hp <= 0) {
    await die(mob, who);
    return;
  }
  run("UPDATE player SET hp = ? WHERE id = 1", hp);
  journal(t("log.foeHit", { name: shown("monsters", mob.id) || mob.name, verb: currentLang() === "en" ? t("verb.lunge") : mob.verb }), who.steps);
}

// 死了不删进度。人回到这座世界的第一座城，血回满，钱丢掉一半。钥匙和任务留着。
async function die(mob: Mob, who: Player): Promise<void> {
  const fell = here() ? shown("regions", here()!.id) || here()!.name : "";
  const lost = Math.floor(who.gold / 2);
  if (mob.boss) run("UPDATE monsters SET hp = max_hp WHERE id = ?", mob.id);
  const start = who.world_id ? startSpot(who.world_id) : undefined;
  const town = who.world_id && start
    ? get<{ x: number; y: number; name: string }>(
        "SELECT x, y, name FROM regions WHERE world_id = ? AND x = ? AND y = ?",
        who.world_id,
        start.x,
        start.y,
      )
    : undefined;
  if (!who.world_id || !town) {
    run("UPDATE player SET hp = 1, gold = gold - ?, mode = 'explore', focus_id = NULL WHERE id = 1", lost);
    journal(fell ? t("log.fellThere", { place: fell, lost }) : t("log.fell", { lost }), who.steps);
    ensureTutorialGold();
    return;
  }
  await generateRegion(who.world_id, town.x, town.y);
  const spot = get<{ id: string; local_w: number; local_h: number }>(
    "SELECT id, local_w, local_h FROM regions WHERE world_id = ? AND x = ? AND y = ?",
    who.world_id,
    town.x,
    town.y,
  );
  const x = Math.floor((spot?.local_w ?? 2) / 2);
  const y = Math.floor((spot?.local_h ?? 2) / 2);
  run(
    "UPDATE player SET hp = max_hp, gold = gold - ?, world_id = ?, rx = ?, ry = ?, x = ?, y = ?, mode = 'explore', focus_id = NULL WHERE id = 1",
    lost,
    who.world_id,
    town.x,
    town.y,
    x,
    y,
  );
  const townName = (spot?.id ? shown("regions", spot.id) : "") || town.name;
  journal(fell ? t("log.wokeThere", { place: fell, town: townName, lost }) : t("log.woke", { town: townName, lost }), who.steps);
  ensureTutorialGold();
}

async function buy(itemId: string): Promise<void> {
  const who = mustPlayer();
  const npc = who?.focus_id ? get<Npc>("SELECT * FROM npcs WHERE id = ?", who.focus_id) : undefined;
  if (!who || !npc || !npc.shop) return;
  const stock = parseStock(npc.stock);
  const item = stock.find((row) => row.id === itemId);
  if (!item) return;
  ensureTutorialGold();
  const fresh = player();
  const purse = fresh?.gold ?? who.gold;
  const price = item.price > 0 ? item.price : priceOf(item.kind, worldScaled(who.world_id));
  if (purse < price) {
    journal(t("log.poor"), who.steps);
    return;
  }
  run("UPDATE player SET gold = gold - ? WHERE id = 1", price);
  giveItem(item.id);
  journal(t("log.bought", { name: shown("items", item.id) || item.name }), who.steps);
  pulseSave();
  if (npc.stock_hold) repriceShelf(npc, player()?.gold ?? 0, worldScaled(who.world_id));
  await mark("shop");
}

function giveItem(itemId: string): void {
  const row = get<{
    world_id: string;
    name: string;
    kind: string;
    power: number;
    trait: string;
    durability: number;
    heal: number;
    affix: string;
    affix_name: string;
    affix_skill_name: string;
    affix_skill_effect: string;
    affix_skill_cost: number;
    price: number;
    note: string;
  }>(
    `SELECT world_id, name, kind, power, trait, durability, heal, affix, affix_name,
      affix_skill_name, affix_skill_effect, affix_skill_cost, price, note
     FROM items WHERE id = ?`,
    itemId,
  );
  const gear = row?.kind === "weapon" || row?.kind === "armor" || row?.kind === "trinket";
  if (!row || !gear || row.note === "copy") {
    addItem(itemId, 1);
    return;
  }
  const id = nid();
  run(
    `INSERT INTO items (
      id, world_id, name, kind, note, power, trait, durability, heal, affix, affix_name,
      affix_skill_name, affix_skill_effect, affix_skill_cost, price
    ) VALUES (?, ?, ?, ?, 'copy', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    row.world_id,
    row.name,
    row.kind,
    row.power,
    row.trait,
    row.durability > 0 ? row.durability : 20,
    row.heal,
    row.affix,
    row.affix_name,
    row.affix_skill_name,
    row.affix_skill_effect,
    row.affix_skill_cost,
    row.price,
  );
  addItem(id, 1);
}

function repriceShelf(npc: Npc, gold: number, scaled: boolean): void {
  const next = parseStock(npc.stock).map((row) => {
    const own = get<{ price: number }>("SELECT price FROM items WHERE id = ?", row.id);
    return { ...row, price: quotePrice(shelfFloor(row.kind, own?.price ?? 0, scaled), gold, scaled) };
  });
  run("UPDATE npcs SET stock = ?, stock_hold = 0 WHERE id = ?", JSON.stringify(next), npc.id);
}

async function sell(itemId: string): Promise<void> {
  const who = mustPlayer();
  const item = get<{ id: string; name: string; kind: string; price: number }>(
    "SELECT id, name, kind, price FROM items WHERE id = ?",
    itemId,
  );
  if (!who || !item || item.kind === "key" || item.kind === "thing" || item.kind === "token") return;
  if (questNeeds(item.id)) {
    journal(t("log.keepQuest"), who.steps);
    return;
  }
  if (!takeItem(item.id, 1)) return;
  clearWorn(who, item.id);
  const listed = item.price > 0 ? item.price : priceOf(item.kind, worldScaled(who.world_id));
  const price = Math.max(1, Math.floor(listed / 2));
  run("UPDATE player SET gold = gold + ? WHERE id = 1", price);
  journal(t("log.sold", { name: shown("items", item.id) || item.name, price }), who.steps);
}

async function acceptQuest(id: string): Promise<void> {
  const who = player();
  const quest = get<Quest>("SELECT * FROM quests WHERE id = ?", id);
  if (!who || !quest || quest.status !== "offered" || quest.giver_id !== who.focus_id) return;
  run("UPDATE quests SET status = 'active' WHERE id = ?", id);
  reviveQuestTargets();
  const next = get<Quest>("SELECT * FROM quests WHERE id = ?", id);
  const brief = next ? liveBrief(next) : t("quest.active");
  const spoken = next ? questSay(next) : "";
  if (spoken) journal(spoken, who.steps);
  journal(brief, who.steps);
  event(here()?.id, t("log.accepted", { brief }));
  progressVisit(here()?.id ?? "");
  await mark("quest");
}

async function turnIn(id: string): Promise<void> {
  const who = player();
  const quest = get<Quest>("SELECT * FROM quests WHERE id = ?", id);
  if (!who || !quest || quest.status !== "active") return;
  if (!canTurn(quest, who.focus_id)) return;
  if (quest.template === "deliver") {
    const itemId = quest.target_ref.split("|")[0] ?? "";
    if (!itemId || !takeItem(itemId, 1)) {
      journal(t("log.noItem"), who.steps);
      return;
    }
  }
  run("UPDATE quests SET status = 'done', count_have = count_need WHERE id = ?", id);
  const pay = turnInGold(quest, who);
  run("UPDATE player SET gold = gold + ? WHERE id = 1", pay);
  let rewardId = quest.reward_item;
  if (quest.template === "boss" && who.world_id && !rewardId) {
    rewardId = (await mintRare(who.world_id, "quest")) || null;
    if (rewardId) run("UPDATE quests SET reward_item = ? WHERE id = ?", rewardId, id);
  }
  const reward = rewardId ? get<{ name: string; kind: string; note: string }>("SELECT name, kind, note FROM items WHERE id = ?", rewardId) : undefined;
  const qty = Math.max(1, quest.reward_qty || 1);
  if (rewardId && reward?.name) {
    if (reward.kind === "token" || reward.note === "token") addItem(rewardId, qty);
    else giveItem(rewardId);
  }
  const kit = grantTutorialKit(quest, who.world_id);
  noteDeed("quest_done", quest.id, who);
  const named = reward?.name ? shown("items", rewardId || "") || reward.name : "";
  const rewardText = named ? (qty > 1 ? `${qty}${currentLang() === "en" ? " " : "个"}${named}` : named) : "";
  const extra = kit.length
    ? (currentLang() === "en" ? `, and ${kit.join(", ")}` : `，还有${kit.join("、")}`)
    : rewardText
      ? (currentLang() === "en" ? `, and ${rewardText}` : `，还有${rewardText}`)
      : "";
  journal(t("log.paid", { pay, extra }), who.steps);
  ensureTutorialGold();
  const npc = who.focus_id ? get<Npc>("SELECT * FROM npcs WHERE id = ?", who.focus_id) : undefined;
  const said = npc ? await doneLine(npc, quest, who.world_id) : t("done.plain");
  if (npc) journal(`${shown("npcs", npc.id) || npc.name}${currentLang() === "en" ? ": " : "："}${said}`, who.steps);
  const done = get<Quest>("SELECT * FROM quests WHERE id = ?", id) ?? quest;
  await advanceChain(done);
  ensureTutorialGold();
  const region = here();
  if (who.world_id && region) await offerChainQuests(who.world_id, region);
  ensureTutorialGold();
  pulseSave();
  if (done.template === "boss" && done.chain_kind === "main" && who.world_id) {
    const chain = get<{ length: number }>("SELECT length FROM chains WHERE id = ?", done.chain_id);
    if (chain && (done.chain_step ?? 0) >= chain.length) {
      const wrap = await wrapGoalDone(done, who.world_id, npc);
      run("UPDATE worlds SET goal_done = ? WHERE id = ?", wrap, who.world_id);
      journal(wrap, who.steps);
    }
  } else if (done.template === "boss" && !done.chain_id && who.world_id) {
    const wrap = await wrapGoalDone(done, who.world_id, npc);
    run("UPDATE worlds SET goal_done = ? WHERE id = ?", wrap, who.world_id);
    journal(wrap, who.steps);
  }
  await mark("quest");
}

async function doneLine(npc: Npc, quest: Quest, worldId: string | null): Promise<string> {
  const tone = worldTone(worldId);
  const data = await completeJsonSoft(
    currentLang() === "en"
      ? "In this person's voice, say the matter is done. Fit the local tone. Do not give items, assign a new quest, or invent names. Write in English. Return only JSON: {\"say\":\"\"}."
      : "用这个人的口气说一句，这件事办完了。要贴合人设和这片地方的调子。不要再给东西，不要再派新任务，不要新编人名地名。只返回 JSON：{\"say\":\"\"}。",
    currentLang() === "en"
      ? `${tone}\nSpeaker: ${shown("npcs", npc.id) || npc.name}, ${npc.role}. Voice: ${npc.voice}. Cares: ${npc.cares}.\nThis matter: ${questSay(quest)}\nLook: ${seenLine(npc) || "ordinary"}`
      : `${tone}\n说话的人：${npc.name}，${npc.role}。口气：${npc.voice}。在意：${npc.cares}。\n这件事：${questSay(quest)}\n外貌：${seenLine(npc) || "平常"}`,
  );
  const say = data && typeof data === "object" ? text((data as { say?: unknown }).say, "") : "";
  if (!say || /给你|获得|新任务|任务完成|give you|quest complete/i.test(say)) return t("done.plain");
  return say.slice(0, 80);
}

async function wrapGoalDone(quest: Quest, worldId: string, npc?: Npc): Promise<string> {
  const fallback = t("done.wrap");
  const tone = worldTone(worldId);
  const data = await completeJsonSoft(
    currentLang() === "en"
      ? "Write one short narrator line that the great matter of this land is settled. Fit the tone. Do not give rewards or invent names. Write in English. Return only JSON: {\"line\":\"\"}."
      : "用旁白写一句短话，说明这片地方的大事已经了结。要贴合调子和这件事的说法。不要发奖励，不要新编人名地名。只返回 JSON：{\"line\":\"\"}。",
    currentLang() === "en"
      ? `${tone}\nGreat matter: ${liveBrief(quest)}\nWho turned it in: ${npc ? `${shown("npcs", npc.id) || npc.name}, ${npc.role}` : "someone"}`
      : `${tone}\n大事：${liveBrief(quest)}\n交差的人：${npc ? `${npc.name}，${npc.role}` : "有人"}`,
  );
  const line = data && typeof data === "object" ? text((data as { line?: unknown }).line, "") : "";
  if (!line || /给你|获得|新任务|任务完成|give you|quest complete/i.test(line)) return fallback;
  return line.slice(0, 80);
}

function worldTone(worldId: string | null | undefined): string {
  if (!worldId) return "";
  const row = get<{ tone: string; pitch: string; name: string }>(
    "SELECT tone, pitch, name FROM worlds WHERE id = ?",
    worldId,
  );
  if (!row) return "";
  return currentLang() === "en"
    ? `World: ${row.name}\nOpening: ${row.pitch}\nTone: ${row.tone}`
    : `世界：${row.name}\n开局话：${row.pitch}\n调子：${row.tone}`;
}

function forget(id: string): void {
  const who = player();
  if (!who?.focus_id || who.mode !== "talk") return;
  run("DELETE FROM npc_memories WHERE id = ? AND npc_id = ?", id, who.focus_id);
  journal(t("log.forgot"), who.steps);
}

function keepLine(npcId: string, speaker: string, line: string, step: number): void {
  run("INSERT INTO talk_lines (npc_id, speaker, text, step) VALUES (?, ?, ?, ?)", npcId, speaker, line.slice(0, 160), step);
  const ids = all<{ id: number }>("SELECT id FROM talk_lines WHERE npc_id = ? ORDER BY id DESC", npcId);
  for (const row of ids.slice(20)) run("DELETE FROM talk_lines WHERE id = ?", row.id);
}

function recentLines(npcId: string): string {
  const rows = all<{ speaker: string; text: string }>(
    "SELECT speaker, text FROM talk_lines WHERE npc_id = ? ORDER BY id DESC LIMIT 20",
    npcId,
  ).reverse();
  if (!rows.length) return "";
  return currentLang() === "en"
    ? `Recent lines: ${rows.map((row) => `${row.speaker}: ${row.text}`).join(" / ")}`
    : `最近的话：${rows.map((row) => `${row.speaker}：${row.text}`).join(" / ")}`;
}

function clearBeside(x: number, y: number): void {
  const region = here();
  if (!region) return;
  const tiles = parseGrid(region.tiles);
  const floor = floorChar(region.biome as Biome);
  const near: Array<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  for (const [dx, dy] of near) {
    const nx = x + dx;
    const ny = y + dy;
    if (tiles[ny]?.[nx] !== "+") continue;
    tiles[ny][nx] = floor;
    run("UPDATE regions SET tiles = ? WHERE id = ?", stringifyGrid(tiles), region.id);
    return;
  }
}

function betray(id: string): void {
  const who = player();
  const quest = get<Quest>("SELECT * FROM quests WHERE id = ?", id);
  if (!who || !quest || !quest.allow_betray || quest.giver_id !== who.focus_id) return;
  if (quest.status !== "offered" && quest.status !== "active") return;
  run("UPDATE quests SET status = 'failed' WHERE id = ?", id);
  noteDeed("enemy_of", quest.giver_id, who);
  const name = shown("npcs", quest.giver_id) || get<{ name: string }>("SELECT name FROM npcs WHERE id = ?", quest.giver_id)?.name || "";
  journal(name ? t("log.betrayed", { name }) : t("log.betrayedPlain"), who.steps);
  event(here()?.id, name ? t("log.betrayed", { name }) : t("log.betrayedPlain"));
}

async function askNpc(npc: Npc, who: Player, line: string): Promise<{ say: string; memory: string } | null> {
  const memories = all<{ text: string }>("SELECT text FROM npc_memories WHERE npc_id = ? ORDER BY step DESC LIMIT 8", npc.id)
    .map((row) => row.text)
    .reverse();
  const facts = heardFacts(npc.id);
  const related = relationLines(npc.relations);
  const bag = bagLines();
  const angry = get<{ id: string }>(
    "SELECT id FROM npc_rules WHERE npc_id = ? AND applied = 1 AND effect = 'angry' LIMIT 1",
    npc.id,
  );
  const skill = who.open_skill
    ? currentLang() === "en"
      ? `\nYou may lean into this tendency, but do not change facts: ${who.open_skill}`
      : `\n可以顺着这个倾向聊，但不能因此改事实：${who.open_skill}`
    : "";
  const seen = seenLine(npc);
  const tone = worldTone(who.world_id);
  const prompt = (
    currentLang() === "en"
      ? [
          tone,
          `Identity: ${shown("npcs", npc.id) || npc.name}, ${npc.role}. Voice: ${npc.voice}. Cares: ${npc.cares}. Never: ${npc.never}`,
          seen ? `What the other person sees: ${seen.replace(/^You see /, "")}` : "",
          npc.public_line ? `Would say in public: ${npc.public_line}` : "",
          npc.opinion ? `Opinion: ${npc.opinion}` : "",
          memories.length ? `Remembers: ${memories.join("; ")}` : "Remembers: nothing",
          related.length ? `Tied to these people and things: ${related.join("; ")}` : "",
          facts.length ? `Known facts: ${facts.join("; ")}` : "Known facts: none",
          `The other person carries: ${bag || "little"}`,
          angry ? "Mood: remembers what you did, and is not pleased." : "Mood: ordinary.",
          recentLines(npc.id),
          `The other person says: ${line}`,
          'Return only JSON: {"say":"","memory":""}. memory is one line to remember.',
          skill,
        ]
      : [
          tone,
          `身份：${npc.name}，${npc.role}。口气：${npc.voice}。在意：${npc.cares}。绝不：${npc.never}`,
          seen ? `对方看见的是：${seen.replace(/^你看见/, "")}` : "",
          npc.public_line ? `会当众说：${npc.public_line}` : "",
          npc.opinion ? `看法：${npc.opinion}` : "",
          memories.length ? `记得：${memories.join("；")}` : "记得：没有",
          related.length ? `和这些人、这些东西有关：${related.join("；")}` : "",
          facts.length ? `知道的事：${facts.join("；")}` : "知道的事：没有",
          `对方带着：${bag || "没什么"}`,
          angry ? "心情：记得你做的事，并不高兴。" : "心情：平常。",
          recentLines(npc.id),
          `对方说：${line}`,
          "只返回 JSON：{\"say\":\"\",\"memory\":\"\"}。memory 是一句要记住的话。",
          skill,
        ]
  )
    .filter(Boolean)
    .join("\n");
  let extra = "";
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const data = await completeJsonSoft(skillText("talk", currentLang()), `${prompt}\n${extra}`);
    if (!data || typeof data !== "object") return null;
    const say = text((data as { say?: unknown }).say, "");
    const memory = text((data as { memory?: unknown }).memory, "");
    if (!say) {
      extra = currentLang() === "en" ? "The last line was empty." : "上一句是空的。";
      continue;
    }
    if (badSpeech(say, memory)) {
      extra = currentLang() === "en" ? "Do not give things that are not in the bag, and do not declare a quest finished." : "不要发放背包里没有的东西，不要宣布任务已经完成。";
      continue;
    }
    return { say: say.slice(0, 160), memory };
  }
  return null;
}

async function reflect(npc: Npc, who: Player): Promise<void> {
  const tone = worldTone(who.world_id);
  const data = await completeJsonSoft(
    currentLang() === "en"
      ? "Write one sentence of this person's opinion of the player. Fit the tone. Do not give items or declare a quest done. Write in English. Return only JSON: {\"opinion\":\"\"}."
      : "用一句话写下这个人对玩家的看法。要贴合人设和地方调子。不要发东西，不要宣布任务完成。只返回 JSON：{\"opinion\":\"\"}。",
    currentLang() === "en"
      ? `${tone}\n${shown("npcs", npc.id) || npc.name}, ${npc.role}. Voice: ${npc.voice}. Existing opinion: ${npc.opinion || "none"}. Player steps ${who.steps}.`
      : `${tone}\n${npc.name}，${npc.role}。口气：${npc.voice}。已有看法：${npc.opinion || "没有"}。玩家步数 ${who.steps}。`,
  );
  const opinion = data && typeof data === "object" ? text((data as { opinion?: unknown }).opinion, "") : "";
  if (opinion && !badSpeech(opinion, "")) run("UPDATE npcs SET opinion = ? WHERE id = ?", opinion.slice(0, 80), npc.id);
}

async function writeSighting(regionId: string): Promise<void> {
  const events = all<{ text: string }>("SELECT text FROM region_events WHERE region_id = ? ORDER BY step", regionId).map((row) => row.text);
  let line = t("seen.came");
  if (events.length) {
    const data = await completeJsonSoft(skillText("sighting", currentLang()), events.join("\n"));
    const got = data && typeof data === "object" ? text((data as { sighting?: unknown }).sighting, "") : "";
    line = (got || events[0] || line).slice(0, 80);
  }
  run("UPDATE regions SET sighting = ? WHERE id = ?", line, regionId);
}

async function mark(kind: string): Promise<void> {
  const who = player();
  if (!who) return;
  const scene = counts(who.scene_counts);
  scene[kind] = (scene[kind] ?? 0) + 1;
  const marks = who.skill_marks + 1;
  let skill = who.open_skill;
  if (marks % 8 === 0) skill = await nextSkill(scene, skill);
  run("UPDATE player SET scene_counts = ?, skill_marks = ?, open_skill = ? WHERE id = 1", JSON.stringify(scene), marks, skill);
}

async function nextSkill(scene: Record<string, number>, previous: string): Promise<string> {
  const data = await completeJsonSoft(
    currentLang() === "en"
      ? "From these counts, write one line for later generation about which kind of thing to place more of. Do not write it as narrator to the player, and do not say the player already. Do not give items, finish quests, or change existing people. Write in English. Return only JSON: {\"skill\":\"\"}."
      : "根据这些次数，写一句给后面生成用的话，说明以后多安排哪一类东西。不要写成对玩家的旁白，不要出现「玩家已经」。不要发物品，不要完成任务，不要改已有的人。只返回 JSON：{\"skill\":\"\"}。",
    JSON.stringify(scene),
  );
  const skill = data && typeof data === "object" ? text((data as { skill?: unknown }).skill, "") : "";
  if (skill && !/给你|任务完成|获得|改身份|玩家已经|玩家接下来|give you|quest complete|already/i.test(skill)) return skill.slice(0, 160);
  return heuristic(scene, previous);
}

function heuristic(scene: Record<string, number>, previous: string): string {
  const order = ["fight", "talk", "look", "shop", "quest", "cross"];
  let top = order[0] ?? "talk";
  for (const key of order) if ((scene[key] ?? 0) > (scene[top] ?? 0)) top = key;
  if ((scene[top] ?? 0) <= 0) return previous;
  const lines: Record<string, string> = {
    fight: t("skill.fight"),
    talk: t("skill.talk"),
    look: t("skill.look"),
    shop: t("skill.shop"),
    quest: t("skill.quest"),
    cross: t("skill.cross"),
  };
  return lines[top] ?? previous;
}

function noteDeed(kind: string, ref: string, who: Player | undefined): void {
  if (!who?.world_id) return;
  const id = nid();
  run(
    "INSERT INTO deeds (id, kind, ref, step, world_id, origin_x, origin_y) VALUES (?, ?, ?, ?, ?, ?, ?)",
    id,
    kind,
    ref,
    who.steps,
    who.world_id,
    who.rx,
    who.ry,
  );
  const region = here();
  if (!region) return;
  const npcs = all<{ id: string }>("SELECT id FROM npcs WHERE region_id = ?", region.id);
  for (const npc of npcs) run("INSERT OR IGNORE INTO heard (npc_id, deed_id) VALUES (?, ?)", npc.id, id);
  applyRules(region.id, who.rx, who.ry);
}

function spread(worldId: string, x: number, y: number): void {
  const deeds = all<{ id: string; origin_x: number; origin_y: number; spread_ring: number }>(
    "SELECT id, origin_x, origin_y, spread_ring FROM deeds WHERE world_id = ?",
    worldId,
  );
  for (const deed of deeds) {
    const dist = Math.abs(deed.origin_x - x) + Math.abs(deed.origin_y - y);
    if (dist === deed.spread_ring) run("UPDATE deeds SET spread_ring = spread_ring + 1 WHERE id = ?", deed.id);
  }
}

function hear(region: Region): void {
  const npcs = all<{ id: string; relations: string }>("SELECT id, relations FROM npcs WHERE region_id = ?", region.id);
  const deeds = all<{ id: string; kind: string; ref: string; origin_x: number; origin_y: number; spread_ring: number }>(
    "SELECT id, kind, ref, origin_x, origin_y, spread_ring FROM deeds WHERE world_id = ?",
    region.world_id,
  );
  for (const npc of npcs) {
    const related = readRelations(npc.relations).some((rel) => rel.of === "npc");
    if (!related) continue;
    const rules = all<{ when_kind: string; when_ref: string }>(
      "SELECT when_kind, when_ref FROM npc_rules WHERE npc_id = ?",
      npc.id,
    );
    for (const deed of deeds) {
      const dist = Math.abs(deed.origin_x - region.x) + Math.abs(deed.origin_y - region.y);
      if (dist <= 0 || dist > deed.spread_ring) continue;
      if (!rules.some((rule) => rule.when_kind === deed.kind && rule.when_ref === deed.ref)) continue;
      run("INSERT OR IGNORE INTO heard (npc_id, deed_id) VALUES (?, ?)", npc.id, deed.id);
    }
  }
}

function applyRules(regionId: string, rx: number, ry: number): void {
  const npcs = all<{ id: string }>("SELECT id FROM npcs WHERE region_id = ?", regionId);
  for (const npc of npcs) {
    const rules = all<{ id: string; when_kind: string; when_ref: string; effect: string; extra_line: string }>(
      "SELECT id, when_kind, when_ref, effect, extra_line FROM npc_rules WHERE npc_id = ? AND applied = 0",
      npc.id,
    );
    for (const rule of rules) {
      if (rule.when_kind === "has_item") {
        if (!hasItem(rule.when_ref)) continue;
      } else {
        const deed = get<{ id: string; origin_x: number; origin_y: number }>(
          "SELECT id, origin_x, origin_y FROM deeds WHERE kind = ? AND ref = ? ORDER BY step DESC LIMIT 1",
          rule.when_kind,
          rule.when_ref,
        );
        if (!deed) continue;
        const dist = Math.abs(deed.origin_x - rx) + Math.abs(deed.origin_y - ry);
        const heard = get<{ npc_id: string }>("SELECT npc_id FROM heard WHERE npc_id = ? AND deed_id = ?", npc.id, deed.id);
        if (dist > 0 && !heard) continue;
      }
      run("UPDATE npc_rules SET applied = 1 WHERE id = ?", rule.id);
      if (rule.effect === "angry" && rule.extra_line) {
        run("INSERT INTO npc_memories (id, npc_id, text, step) VALUES (?, ?, ?, ?)", nid(), npc.id, rule.extra_line, player()?.steps ?? 0);
      }
      if (rule.effect === "shop_closed") run("UPDATE npcs SET shop = 0 WHERE id = ?", npc.id);
    }
  }
}

function progressVisit(regionId: string): void {
  if (!regionId) return;
  const place = get<{ name: string }>("SELECT name FROM regions WHERE id = ?", regionId)?.name ?? "";
  const quests = all<Quest>("SELECT * FROM quests WHERE status = 'active' AND template = 'visit' AND target_ref = ?", regionId);
  for (const quest of quests) {
    if (quest.count_have >= quest.count_need) continue;
    bumpQuest(quest);
    const fresh = get<Quest>("SELECT * FROM quests WHERE id = ?", quest.id) ?? quest;
    journal(liveBrief(fresh), player()?.steps ?? 0);
  }
}

function speakOffered(npcId: string, steps: number): void {
  const quests = all<Quest>("SELECT * FROM quests WHERE status = 'offered' AND giver_id = ?", npcId);
  for (const quest of quests) {
    const spoken = questSay(quest);
    if (spoken) journal(spoken, steps);
  }
}

function progressRest(regionId: string): void {
  if (!regionId) return;
  const quests = all<Quest>("SELECT * FROM quests WHERE status = 'active' AND template = 'rest' AND target_ref = ?", regionId);
  for (const quest of quests) {
    if (quest.count_have >= quest.count_need) continue;
    bumpQuest(quest);
  }
}

const TOKEN_NEED = 100;

export function ensureTutorialGold(): void {
  const who = player();
  if (!who?.world_id) return;
  const quest = get<Quest>(
    `SELECT quests.* FROM quests
     JOIN items ON items.id = substr(quests.target_ref, 1, instr(quests.target_ref, '|') - 1)
     WHERE quests.status IN ('offered', 'active') AND quests.template = 'deliver' AND items.note = 'tutorial-buy'
     LIMIT 1`,
  );
  if (!quest) return;
  const itemId = quest.target_ref.split("|")[0] ?? "";
  if (!itemId || hasItem(itemId)) return;
  const item = get<{ id: string; name: string; kind: string; price: number }>(
    "SELECT id, name, kind, price FROM items WHERE id = ?",
    itemId,
  );
  if (!item) return;
  const shelf = get<{ stock: string }>(
    "SELECT stock FROM npcs WHERE shop = 1 AND stock LIKE ? LIMIT 1",
    `%${item.id}%`,
  );
  let price = quotePrice(shelfFloor(item.kind, item.price, worldScaled(who.world_id)), who.gold, worldScaled(who.world_id));
  if (shelf?.stock) {
    try {
      const rows = JSON.parse(shelf.stock) as Array<{ id?: string; price?: number }>;
      const listed = rows.find((row) => row.id === item.id)?.price;
      if (listed && listed > 0) price = listed;
    } catch {
      price = quotePrice(shelfFloor(item.kind, item.price, worldScaled(who.world_id)), who.gold, worldScaled(who.world_id));
    }
  }
  const fresh = player();
  const gold = fresh?.gold ?? who.gold;
  if (gold >= price) return;
  const pay = price - gold;
  run("UPDATE player SET gold = gold + ? WHERE id = 1", pay);
  journal(t("log.topUp", { pay, name: shown("items", item.id) || item.name }), fresh?.steps ?? who.steps);
}

async function exchangeTokens(): Promise<void> {
  const who = mustPlayer();
  const npc = who?.focus_id ? get<{ id: string; collector: number }>("SELECT id, collector FROM npcs WHERE id = ?", who.focus_id) : undefined;
  if (!who?.world_id || !npc?.collector) return;
  const token = get<{ id: string; name: string }>("SELECT id, name FROM items WHERE world_id = ? AND note = 'token' LIMIT 1", who.world_id);
  const rare = get<{ id: string; name: string }>("SELECT id, name FROM items WHERE world_id = ? AND note = 'rare-shop' LIMIT 1", who.world_id);
  if (!token || !rare) return;
  const held = get<{ qty: number }>("SELECT qty FROM inventory WHERE item_id = ?", token.id)?.qty ?? 0;
  const tokenName = shown("items", token.id) || token.name;
  const rareName = shown("items", rare.id) || rare.name;
  if (hasItem(rare.id) || get<{ id: string }>("SELECT inventory.item_id AS id FROM inventory JOIN items ON items.id = inventory.item_id WHERE items.note = 'copy' AND items.name = ?", rare.name)) {
    journal(t("log.tradedNone"), who.steps);
    return;
  }
  if (held < TOKEN_NEED) {
    journal(t("log.short", { have: held, need: TOKEN_NEED, name: tokenName }), who.steps);
    return;
  }
  if (!takeItem(token.id, TOKEN_NEED)) return;
  giveItem(rare.id);
  journal(t("log.traded", { n: TOKEN_NEED, item: tokenName, rare: rareName }), who.steps);
}

function turnInGold(quest: Quest, who: Player): number {
  if (quest.template !== "rest" || !quest.phrase.includes("tutorial-pay")) return quest.reward_gold;
  const item = get<{ id: string; kind: string; price: number }>(
    "SELECT id, kind, price FROM items WHERE world_id = ? AND note = 'tutorial-buy' LIMIT 1",
    who.world_id,
  );
  if (!item) return quest.reward_gold;
  const price = quotePrice(shelfFloor(item.kind, item.price, worldScaled(who.world_id)), who.gold, worldScaled(who.world_id));
  return Math.max(0, price - who.gold);
}

function grantTutorialKit(quest: Quest, worldId: string | null): string[] {
  if (!worldId || !quest.phrase.includes("tutorial-kit")) return [];
  const rows = all<{ id: string; name: string }>(
    "SELECT id, name FROM items WHERE world_id = ? AND note = 'tutorial-kit' ORDER BY CASE kind WHEN 'weapon' THEN 0 WHEN 'armor' THEN 1 ELSE 2 END",
    worldId,
  );
  const names: string[] = [];
  for (const row of rows) {
    giveItem(row.id);
    if (row.name) names.push(shown("items", row.id) || row.name);
  }
  return names;
}

function progressTalk(npcId: string): void {
  const quests = all<Quest>("SELECT * FROM quests WHERE status = 'active' AND template = 'talk' AND target_ref = ?", npcId);
  for (const quest of quests) {
    if (quest.count_have >= quest.count_need) continue;
    bumpQuest(quest);
  }
}

function bumpQuest(quest: Quest): void {
  run("UPDATE quests SET count_have = ? WHERE id = ?", Math.min(quest.count_need, quest.count_have + 1), quest.id);
}

function canTurn(quest: Quest, focus: string | null): boolean {
  if (quest.template === "deliver") {
    const [itemId, receiver] = quest.target_ref.split("|");
    return focus === receiver && Boolean(itemId) && hasItem(itemId);
  }
  if (quest.template === "visit") {
    return Boolean(quest.turnin_id) && focus === quest.turnin_id && quest.count_have >= quest.count_need;
  }
  return focus === quest.giver_id && quest.count_have >= quest.count_need;
}

function questNeeds(itemId: string): boolean {
  return Boolean(
    get(
      "SELECT id FROM quests WHERE status = 'active' AND template = 'deliver' AND target_ref LIKE ?",
      `${itemId}|%`,
    ),
  );
}

function reveal(): void {
  const who = player();
  const region = here();
  if (!who || !region || !region.local_w) return;
  const mask = region.mask ? parseGrid(region.mask) : blankMask(region.local_w);
  if (!mask.length) return;
  revealMask(mask, who.x, who.y, 4);
  run("UPDATE regions SET mask = ? WHERE id = ?", stringifyGrid(mask), region.id);
}

function hasFinalKey(worldId: string | null): boolean {
  if (!worldId) return false;
  const keyId = get<{ final_key_id: string }>("SELECT final_key_id FROM worlds WHERE id = ?", worldId)?.final_key_id ?? "";
  return Boolean(keyId) && hasItem(keyId);
}

function freeEdge(regionId: string, tiles: string[][], edge: Edge, prefer: number, steps: number): [number, number] {
  const height = tiles.length;
  const width = tiles[0]?.length ?? 0;
  const cells: Array<[number, number]> = [];
  if (edge === "W" || edge === "E") {
    const x = edge === "W" ? 0 : width - 1;
    for (let y = 0; y < height; y += 1) if (tiles[y]?.[x] !== "+") cells.push([x, y]);
  } else {
    const y = edge === "N" ? 0 : height - 1;
    for (let x = 0; x < width; x += 1) if (tiles[y]?.[x] !== "+") cells.push([x, y]);
  }
  const open = cells.filter(([x, y]) => !blocked(regionId, x, y, steps));
  const pool = open.length ? open : cells;
  pool.sort((a, b) => Math.abs((edge === "W" || edge === "E" ? a[1] : a[0]) - prefer) - Math.abs((edge === "W" || edge === "E" ? b[1] : b[0]) - prefer));
  return pool[0] ?? [Math.floor(width / 2), Math.floor(height / 2)];
}

function blocked(regionId: string, x: number, y: number, steps: number): boolean {
  if (npcAt(regionId, x, y)) return true;
  if (monsterAt(regionId, x, y, steps)) return true;
  return false;
}

function npcAt(regionId: string, x: number, y: number): Npc | undefined {
  return get<Npc>("SELECT * FROM npcs WHERE region_id = ? AND x = ? AND y = ?", regionId, x, y);
}

function propAt(regionId: string, x: number, y: number): Prop | undefined {
  return get<Prop>("SELECT * FROM props WHERE region_id = ? AND x = ? AND y = ?", regionId, x, y);
}

function monsterAt(regionId: string, x: number, y: number, steps: number): Mob | undefined {
  const mob = get<Mob>("SELECT * FROM monsters WHERE region_id = ? AND x = ? AND y = ?", regionId, x, y);
  if (!mob || mob.hp <= 0) return undefined;
  if (mob.dead_until_step != null && mob.dead_until_step <= steps) return undefined;
  return mob;
}

function here(): Region | undefined {
  const who = player();
  if (!who?.world_id) return undefined;
  return get<Region>("SELECT * FROM regions WHERE world_id = ? AND x = ? AND y = ?", who.world_id, who.rx, who.ry);
}

function worldOf(id: string): World | undefined {
  return get<World>("SELECT id, name, pitch, width, height FROM worlds WHERE id = ?", id);
}

function mustPlayer(): Player | undefined {
  return player();
}

function weapon(): boolean {
  return Boolean(
    get(
      "SELECT items.id FROM inventory JOIN items ON items.id = inventory.item_id WHERE items.kind = 'weapon' AND inventory.qty > 0 LIMIT 1",
    ),
  );
}

function event(regionId: string | undefined, line: string): void {
  if (!regionId) return;
  run("INSERT INTO region_events (id, region_id, text, step) VALUES (?, ?, ?, ?)", nid(), regionId, line, player()?.steps ?? 0);
}

function borderNote(world: World, edge: Edge): string {
  const where = edge === "W" ? "x = 0" : edge === "E" ? "x = ?" : edge === "N" ? "y = 0" : "y = ?";
  const arg = edge === "E" ? world.width - 1 : edge === "S" ? world.height - 1 : 0;
  const rows = all<{ id: string; name: string; sighting: string }>(
    `SELECT id, name, sighting FROM regions WHERE world_id = ? AND ${where}`,
    ...(edge === "W" || edge === "N" ? [world.id] : [world.id, arg]),
  );
  const quests = all<Quest>("SELECT * FROM quests WHERE status IN ('offered', 'active')");
  return [
    t("cross.from", { name: shown("worlds", world.id) || world.name }),
    ...rows.map((row) => `${shown("regions", row.id) || row.name}${currentLang() === "en" ? ": " : "："}${row.sighting || t("cross.noSight")}`),
    ...quests.map((quest) => t("cross.open", { brief: liveBrief(quest) })),
  ].join("\n");
}

function sightOf(regionId: string): string {
  return get<{ sighting: string }>("SELECT sighting FROM regions WHERE id = ?", regionId)?.sighting ?? "";
}

function relationLines(raw: string): string[] {
  return readRelations(raw)
    .map((rel) => {
      const name = rel.of === "npc" ? shown("npcs", rel.id) : shown("items", rel.id);
      return name ? `${rel.bond}${currentLang() === "en" ? ": " : "："}${name}` : "";
    })
    .filter(Boolean);
}

function heardFacts(npcId: string): string[] {
  return all<{ kind: string; ref: string }>(
    "SELECT deeds.kind AS kind, deeds.ref AS ref FROM heard JOIN deeds ON deeds.id = heard.deed_id WHERE heard.npc_id = ?",
    npcId,
  ).map((row) => `${row.kind} ${row.ref}`.slice(0, 40));
}

function bagLines(): string {
  return all<{ id: string; name: string; qty: number }>(
    "SELECT items.id AS id, items.name AS name, inventory.qty AS qty FROM inventory JOIN items ON items.id = inventory.item_id",
  )
    .map((row) => `${shown("items", row.id) || row.name}×${row.qty}`)
    .join(currentLang() === "en" ? ", " : "、");
}

function badSpeech(say: string, memory: string): boolean {
  const both = `${say}${memory}`;
  if (/任务(已经)?完成|已经办好|quest (is )?(already )?(complete|done)|already finished/i.test(both)) return true;
  const items = all<{ id: string; name: string }>("SELECT id, name FROM items");
  return items.some((item) => /给你|送给你|give you|here, take/i.test(say) && say.includes(item.name) && !hasItem(item.id));
}

function first(raw: string, fallback: string): string {
  try {
    const rows = JSON.parse(raw) as unknown;
    if (Array.isArray(rows) && typeof rows[0] === "string" && rows[0]) return rows[0];
  } catch {
    return fallback;
  }
  return fallback;
}

function parseStock(raw: string): Array<{ id: string; name: string; kind: string; price: number }> {
  try {
    const rows = JSON.parse(raw) as unknown;
    if (!Array.isArray(rows)) return [];
    const stock: Array<{ id: string; name: string; kind: string; price: number }> = [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const item = row as { id?: unknown; name?: unknown; kind?: unknown; price?: unknown };
      if (typeof item.id !== "string" || typeof item.name !== "string" || typeof item.kind !== "string") continue;
      stock.push({ id: item.id, name: item.name, kind: item.kind, price: typeof item.price === "number" ? item.price : 0 });
    }
    return stock;
  } catch {
    return [];
  }
}

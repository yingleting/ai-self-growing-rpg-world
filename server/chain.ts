import { all, get, run } from "./db.ts";
import { hashSeed, parseGrid } from "./mapgen.ts";
import { completeJsonSoft, llmReady } from "./llm.ts";
import { draftSay, liveBrief, type QuestRow } from "./quest.ts";
import { nameBatch, type NameContext } from "./tools/name.ts";
import { addItem, hasItem, journal, nid, player, text } from "./util.ts";
import { currentLang, t } from "./i18n.ts";
import { edgeWord as edgeWordOf } from "./lang.ts";
import { shown } from "./shown.ts";

export type Edge = "N" | "S" | "E" | "W";
export type ChainKind = "main" | "side" | "cross";
export type Cell = { x: number; y: number; biome: string };

type Home = { x: number; y: number; biome: string; name: string; id: string; boss_role: string };
type StepDraft = {
  template: string;
  giverX: number;
  giverY: number;
  atX: number;
  atY: number;
  reserved: string;
  targetName: string;
  targetRef: string;
  note: string;
};

const EDGES: Edge[] = ["N", "E", "S", "W"];
const FILL = ["visit", "talk", "kill", "deliver"] as const;

export function edgeWord(edge: string): string {
  return edgeWordOf(currentLang(), edge);
}

export function oppositeEdge(edge: Edge): Edge {
  if (edge === "N") return "S";
  if (edge === "S") return "N";
  if (edge === "E") return "W";
  return "E";
}

export function bossCountFor(cells: number): number {
  return Math.max(3, Math.min(5, Math.round(cells / 40) || 3));
}

export function mainBossCount(bosses: number): number {
  return bosses <= 3 ? 2 : 3;
}

export function mainLength(bosses: number): number {
  return bosses <= 3 ? 12 : 16;
}

export function firstWorldOf(worldId: string): boolean {
  return !(get<{ parent_note: string }>("SELECT parent_note FROM worlds WHERE id = ?", worldId)?.parent_note);
}

export function startSpot(worldId: string): Cell | undefined {
  const cells = all<Cell>("SELECT x, y, biome FROM regions WHERE world_id = ?", worldId);
  const saved = get<{ start_x: number; start_y: number }>("SELECT start_x, start_y FROM worlds WHERE id = ?", worldId);
  if (saved && saved.start_x >= 0 && saved.start_y >= 0) {
    const hit = cells.find((cell) => cell.x === saved.start_x && cell.y === saved.start_y);
    if (hit) return hit;
  }
  const towns = cells.filter((cell) => cell.biome === "town").sort(byCoord);
  return towns[0] ?? cells[0];
}

export function rememberStart(worldId: string): Cell | undefined {
  const cells = all<Cell>("SELECT x, y, biome FROM regions WHERE world_id = ?", worldId);
  const towns = cells.filter((cell) => cell.biome === "town").sort(byCoord);
  const town = towns[0] ?? cells[0];
  if (!town) return undefined;
  let start = town;
  if (firstWorldOf(worldId)) {
    const villages = cells.filter((cell) => cell.biome === "village");
    const near = villages.filter((cell) => dist(cell, town) === 1).sort(byCoord)[0];
    start = near ?? villages.sort(byCoord)[0] ?? town;
  }
  run("UPDATE worlds SET start_x = ?, start_y = ? WHERE id = ?", start.x, start.y, worldId);
  return start;
}

export function assignBossRoles(worldId: string, start: Cell): void {
  const homes = all<Home>(
    "SELECT id, x, y, biome, name FROM regions WHERE world_id = ? AND boss_home = 1",
    worldId,
  );
  homes.sort((a, b) => dist(a, start) - dist(b, start) || a.y - b.y || a.x - b.x);
  const mainNeed = mainBossCount(homes.length);
  homes.forEach((home, index) => {
    const role = index >= mainNeed ? "side" : index === mainNeed - 1 ? "final" : "main";
    run("UPDATE regions SET boss_role = ? WHERE id = ?", role, home.id);
  });
}

export async function planChains(
  worldId: string,
  cells: Cell[],
  brief: { name: string; tone: string; truths: string[] },
  pitch: string,
  parentNote: string,
): Promise<void> {
  const start = rememberStart(worldId) ?? startSpot(worldId) ?? cells.filter((cell) => cell.biome === "town").sort(byCoord)[0] ?? cells[0];
  if (!start) return;
  assignBossRoles(worldId, start);
  const spots = spreadCells(cells, start);
  const homes = all<Home>(
    "SELECT id, x, y, biome, name, boss_role FROM regions WHERE world_id = ? AND boss_home = 1",
    worldId,
  );
  await nameNeeded(worldId, [start, ...homes], brief, pitch);
  const namedHomes = all<Home>(
    "SELECT id, x, y, biome, name, boss_role FROM regions WHERE world_id = ? AND boss_home = 1",
    worldId,
  );
  homes.splice(0, homes.length, ...namedHomes);
  const mainHomes = homes.filter((home) => home.boss_role === "main" || home.boss_role === "final")
    .sort((a, b) => dist(a, start) - dist(b, start));
  const sideHomes = homes.filter((home) => home.boss_role === "side");
  const tutorial = firstWorldOf(worldId);
  const people = await reservePeople(worldId, spots, brief, pitch, 24 + sideHomes.length * 6 + (tutorial ? 4 : 0));
  const item = get<{ id: string; name: string }>(
    "SELECT id, name FROM items WHERE world_id = ? AND note = 'tutorial-buy' LIMIT 1",
    worldId,
  ) ?? get<{ id: string; name: string }>(
    "SELECT id, name FROM items WHERE world_id = ? AND kind = 'trade' LIMIT 1",
    worldId,
  );
  const mainSteps = buildMainSteps(start, cells, spots, mainHomes, people, item, tutorial);
  writeChain(worldId, "main", mainSteps.length, "", mainSteps);
  sideHomes.forEach((home, index) => {
    const sideSteps = buildSideSteps(start, cells, spots, home, people, index, item);
    writeChain(worldId, "side", sideSteps.length, "", sideSteps);
  });
  const length = mainSteps.length;
  const crossNeed = 2 + (hashSeed(`${worldId}:cross`) % 3);
  for (let index = 0; index < crossNeed; index += 1) {
    const edge = EDGES[(hashSeed(`${worldId}:edge:${index}`) + index) % EDGES.length] ?? "N";
    const crossLen = 3 + (hashSeed(`${worldId}:clen:${index}`) % 2);
    writeChain(worldId, "cross", Math.min(crossLen, length - 1), edge, buildCrossSteps(crossLen, start, spots, people, edge, index));
  }
  if (parentNote.split("\n").some((line) => line.startsWith("未了：") || line.startsWith("Unfinished:"))) {
    // 旧事仍走原来的零散线索，不并进主线。
  }
  const used = all<{ giver_x: number; giver_y: number; at_x: number; at_y: number }>(
    "SELECT giver_x, giver_y, at_x, at_y FROM chain_steps WHERE world_id = ?",
    worldId,
  );
  await nameNeeded(
    worldId,
    used.flatMap((row) => [
      { x: row.giver_x, y: row.giver_y },
      { x: row.at_x, y: row.at_y },
    ]).filter((cell) => cell.x >= 0 && cell.y >= 0),
    brief,
    pitch,
  );
  refreshStepPlaces(worldId);
  syncReservedPlaces(worldId);
  bindVisitReceivers();
}

export async function offerChainQuests(worldId: string, region: { id: string; x: number; y: number }): Promise<void> {
  bindReserved(worldId, region);
  bindVisitReceivers();
  const hold = get<{ main_hold: number; guide_quest: string }>(
    "SELECT main_hold, guide_quest FROM worlds WHERE id = ?",
    worldId,
  );
  const chains = all<{ id: string; kind: string; length: number; edge: string; dest_world: string; done: number }>(
    "SELECT id, kind, length, edge, dest_world, done FROM chains WHERE world_id = ? AND done = 0",
    worldId,
  );
  const incoming = all<{ id: string; kind: string; length: number; edge: string; dest_world: string; world_id: string }>(
    "SELECT id, kind, length, edge, dest_world, world_id FROM chains WHERE dest_world = ? AND done = 0 AND kind = 'cross'",
    worldId,
  );
  const mainDone = mainStepsDone(worldId);
  const start = startSpot(worldId);
  const opening = !hold?.main_hold && mainDone === 0 && start && region.x === start.x && region.y === start.y;
  for (const chain of chains) {
    if (chain.kind === "main" && hold?.main_hold) continue;
    if (chain.kind === "side" && (mainDone < 2 || teaching(worldId, mainDone))) continue;
    if (opening && chain.kind !== "main") continue;
    await offerNext(chain.id, worldId, region);
  }
  if (!opening && !teaching(worldId, mainDone)) {
    for (const chain of incoming) await offerNext(chain.id, worldId, region);
    await offerCasual(worldId, region);
  }
}

export async function advanceChain(quest: QuestRow): Promise<void> {
  if (!quest.chain_id) return;
  const chain = get<{ id: string; world_id: string; kind: string; length: number; dest_world: string; done: number }>(
    "SELECT id, world_id, kind, length, dest_world, done FROM chains WHERE id = ?",
    quest.chain_id,
  );
  if (!chain) return;
  if (quest.gives_key) giveFinalKey(chain.world_id);
  if ((quest.chain_step ?? 0) >= chain.length) {
    run("UPDATE chains SET done = 1 WHERE id = ?", chain.id);
    if (chain.kind === "cross") await releaseHold(chain.dest_world, quest.id);
    return;
  }
  const who = player();
  if (!who?.world_id) return;
  const region = get<{ id: string; x: number; y: number }>(
    "SELECT id, x, y FROM regions WHERE world_id = ? AND x = ? AND y = ?",
    who.world_id,
    who.rx,
    who.ry,
  );
  if (region) await offerNext(chain.id, who.world_id, region);
}

export function bindCrossWorld(fromWorld: string, edge: string, destWorld: string, created: boolean): QuestRow | undefined {
  run("UPDATE chains SET dest_world = ? WHERE world_id = ? AND kind = 'cross' AND edge = ? AND dest_world = ''", destWorld, fromWorld, edge);
  const accepted = all<QuestRow>(
    `SELECT * FROM quests WHERE chain_kind = 'cross' AND edge = ? AND world_id = ? AND status = 'active' ORDER BY rowid`,
    edge,
    fromWorld,
  );
  for (const quest of accepted) {
    if (quest.template === "cross" && quest.count_have < quest.count_need) {
      run("UPDATE quests SET count_have = count_need WHERE id = ?", quest.id);
    }
  }
  if (!created || !accepted.length) return undefined;
  const guide = accepted[0];
  run("UPDATE worlds SET main_hold = 1, guide_quest = ? WHERE id = ?", guide.id, destWorld);
  return guide;
}

export async function releaseHold(destWorld: string, questId: string): Promise<void> {
  if (!destWorld) return;
  const hold = get<{ guide_quest: string; main_hold: number }>(
    "SELECT guide_quest, main_hold FROM worlds WHERE id = ?",
    destWorld,
  );
  if (!hold?.main_hold) return;
  if (hold.guide_quest && hold.guide_quest !== questId) {
    const lead = get<{ chain_id: string }>("SELECT chain_id FROM quests WHERE id = ?", hold.guide_quest);
    const done = get<{ chain_id: string }>("SELECT chain_id FROM quests WHERE id = ?", questId);
    if (!lead?.chain_id || lead.chain_id !== done?.chain_id) return;
  }
  run("UPDATE worlds SET main_hold = 0, guide_quest = '' WHERE id = ?", destWorld);
  const who = player();
  if (!who?.world_id || who.world_id !== destWorld) return;
  const region = get<{ id: string; x: number; y: number }>(
    "SELECT id, x, y FROM regions WHERE world_id = ? AND x = ? AND y = ?",
    destWorld,
    who.rx,
    who.ry,
  );
  if (region) await offerChainQuests(destWorld, region);
}

export function reviveRegion(regionId: string): void {
  run(
    "UPDATE monsters SET hp = max_hp, dead_until_step = NULL WHERE region_id = ? AND hp <= 0 AND final_boss = 0",
    regionId,
  );
}

export function reviveQuestTargets(): void {
  const quests = all<QuestRow>("SELECT * FROM quests WHERE status = 'active' AND template IN ('kill', 'boss') AND count_have < count_need");
  for (const quest of quests) {
    if (!quest.target_ref) continue;
    if (quest.template === "boss") {
      run("UPDATE monsters SET hp = max_hp, dead_until_step = NULL WHERE region_id = ? AND boss = 1 AND hp <= 0 AND final_boss = 0", quest.target_ref);
    } else {
      run("UPDATE monsters SET hp = max_hp, dead_until_step = NULL WHERE region_id = ? AND boss = 0 AND hp <= 0", quest.target_ref);
    }
  }
}

export function pulseSave(): void {
  const who = player();
  if (!who) return;
  run("UPDATE player SET saved_step = ? WHERE id = 1", who.steps);
}

export function rimState(worldId: string): { n: boolean; s: boolean; e: boolean; w: boolean; notes: Record<Edge, string> } {
  const notes: Record<Edge, string> = {
    N: t("rim.n"),
    S: t("rim.s"),
    E: t("rim.e"),
    W: t("rim.w"),
  };
  const hot = { n: false, s: false, e: false, w: false };
  const quests = all<QuestRow>(
    "SELECT * FROM quests WHERE chain_kind = 'cross' AND status IN ('offered', 'active')",
  );
  for (const quest of quests) {
    const edge = rimEdge(worldId, quest);
    if (!edge) continue;
    hot[edge.toLowerCase() as "n" | "s" | "e" | "w"] = true;
    notes[edge] = t("rim.quest", { edge: edgeWord(edge) });
  }
  return { ...hot, notes };
}

function rimEdge(worldId: string, quest: QuestRow): Edge | "" {
  const chain = get<{ world_id: string; dest_world: string; edge: string }>(
    "SELECT world_id, dest_world, edge FROM chains WHERE id = ?",
    quest.chain_id,
  );
  if (!chain?.edge) return "";
  if (chain.world_id === worldId) return chain.edge as Edge;
  if (chain.dest_world === worldId) {
    const seam = get<{ a_world: string; a_edge: string; b_world: string; b_edge: string }>(
      "SELECT a_world, a_edge, b_world, b_edge FROM seams WHERE (a_world = ? AND b_world = ?) OR (a_world = ? AND b_world = ?)",
      chain.world_id,
      worldId,
      worldId,
      chain.world_id,
    );
    if (!seam) return oppositeEdge(chain.edge as Edge);
    return (seam.a_world === worldId ? seam.a_edge : seam.b_edge) as Edge;
  }
  return "";
}

async function offerNext(chainId: string, worldId: string, region: { id: string; x: number; y: number }): Promise<void> {
  const open = get<{ id: string }>(
    "SELECT id FROM quests WHERE chain_id = ? AND status IN ('offered', 'active') LIMIT 1",
    chainId,
  );
  if (open) return;
  const done = get<{ n: number }>("SELECT COUNT(*) AS n FROM quests WHERE chain_id = ? AND status = 'done'", chainId)?.n ?? 0;
  const step = get<StepRow>("SELECT * FROM chain_steps WHERE chain_id = ? AND step = ?", chainId, done + 1);
  if (!step || step.offered) return;
  const chain = get<{ kind: string; edge: string; dest_world: string; world_id: string }>(
    "SELECT kind, edge, dest_world, world_id FROM chains WHERE id = ?",
    chainId,
  );
  if (!chain) return;
  const giver = resolveGiver(step, worldId, region, chain);
  if (!giver) return;
  await plantQuest(step, giver, chain, worldId);
}

export function bindVisitReceivers(): void {
  const visits = all<QuestRow>(
    "SELECT * FROM quests WHERE template = 'visit' AND status IN ('offered', 'active') AND (turnin_id IS NULL OR turnin_id = '')",
  );
  for (const quest of visits) {
    const step = quest.chain_id
      ? get<{ reserved_npc: string; at_x: number; at_y: number; world_id: string }>(
          "SELECT reserved_npc, at_x, at_y, world_id FROM chain_steps WHERE chain_id = ? AND step = ?",
          quest.chain_id,
          quest.chain_step ?? 0,
        )
      : undefined;
    const dest = get<{ id: string; world_id: string; x: number; y: number; generated: number }>(
      "SELECT id, world_id, x, y, generated FROM regions WHERE id = ?",
      quest.target_ref,
    );
    let turnin = step?.reserved_npc || "";
    if (!turnin && dest) {
      turnin =
        get<{ reserved_npc: string }>(
          "SELECT reserved_npc FROM threads WHERE world_id = ? AND at_x = ? AND at_y = ? AND reserved_npc != '' AND template = 'visit' LIMIT 1",
          dest.world_id,
          dest.x,
          dest.y,
        )?.reserved_npc ?? "";
    }
    if (!turnin && dest?.generated) {
      turnin =
        get<{ id: string }>(
          "SELECT id FROM npcs WHERE region_id = ? ORDER BY shop ASC, rowid LIMIT 1",
          dest.id,
        )?.id ?? "";
    }
    if (!turnin) continue;
    run("UPDATE quests SET turnin_id = ? WHERE id = ?", turnin, quest.id);
    if (dest?.generated) {
      const name =
        get<{ name: string }>("SELECT name FROM npcs WHERE id = ?", turnin)?.name ||
        get<{ target_name: string }>("SELECT target_name FROM threads WHERE reserved_npc = ? LIMIT 1", turnin)?.target_name ||
        "";
      if (name) placeReserved(dest.world_id, dest.x, dest.y, turnin, name);
    }
    const fresh = get<QuestRow>("SELECT * FROM quests WHERE id = ?", quest.id);
    if (fresh) run("UPDATE quests SET brief = ? WHERE id = ?", liveBrief(fresh), quest.id);
  }
  const backs = all<QuestRow>(
    "SELECT * FROM quests WHERE template = 'visit' AND status IN ('offered', 'active') AND phrase LIKE '%tutorial-back%' AND (turnin_id IS NULL OR turnin_id = '')",
  );
  for (const quest of backs) {
    const guideId = get<{ guide_id: string }>("SELECT guide_id FROM worlds WHERE id = ?", quest.world_id)?.guide_id ?? "";
    if (!guideId) continue;
    run("UPDATE quests SET turnin_id = ? WHERE id = ?", guideId, quest.id);
  }
}

function resolveGiver(
  step: StepRow,
  worldId: string,
  region: { x: number; y: number },
  chain: { kind: string; dest_world: string; world_id: string },
): { id: string; name: string } | undefined {
  if (step.giver_id) {
    const npc = get<{ id: string; name: string; region_id: string }>("SELECT id, name, region_id FROM npcs WHERE id = ?", step.giver_id);
    if (!npc) return undefined;
    const here = get<{ id: string }>("SELECT id FROM regions WHERE id = ? AND x = ? AND y = ?", npc.region_id, region.x, region.y);
    return here ? { id: npc.id, name: npc.name } : undefined;
  }
  if (step.step > 1) {
    const prev = get<{ template: string; reserved_npc: string }>(
      "SELECT template, reserved_npc FROM chain_steps WHERE chain_id = ? AND step = ?",
      step.chain_id,
      step.step - 1,
    );
    const prevQuest = get<{ giver_id: string; turnin_id: string; target_ref: string }>(
      "SELECT giver_id, turnin_id, target_ref FROM quests WHERE chain_id = ? AND chain_step = ? AND status = 'done'",
      step.chain_id,
      step.step - 1,
    );
    const nextId =
      prev?.template === "visit"
        ? prevQuest?.turnin_id || prev.reserved_npc
        : prev?.template === "deliver"
          ? prevQuest?.target_ref.split("|")[1] || ""
          : prev?.template === "kill" || prev?.template === "rest" || prev?.template === "talk" || prev?.template === "boss"
            ? prevQuest?.giver_id || ""
            : "";
    if (nextId) {
      const npc = get<{ id: string; name: string; region_id: string }>(
        "SELECT id, name, region_id FROM npcs WHERE id = ?",
        nextId,
      );
      if (npc) {
        const here = get<{ id: string }>("SELECT id FROM regions WHERE id = ? AND x = ? AND y = ?", npc.region_id, region.x, region.y);
        if (here) return { id: npc.id, name: npc.name };
      }
    }
  }
  if (chain.kind === "cross" && step.step > 1 && chain.dest_world && chain.dest_world === worldId) {
    return pickNpc(region);
  }
  if (step.giver_x !== region.x || step.giver_y !== region.y) return undefined;
  if (step.step === 1 && chain.kind === "main") {
    const guideId = get<{ guide_id: string }>("SELECT guide_id FROM worlds WHERE id = ?", worldId)?.guide_id ?? "";
    const guide = guideId ? get<{ id: string; name: string }>("SELECT id, name FROM npcs WHERE id = ?", guideId) : undefined;
    if (guide) return guide;
  }
  return pickNpc(region);
}

function pickNpc(region: { x: number; y: number }): { id: string; name: string } | undefined {
  const who = player();
  if (!who?.world_id) return undefined;
  const row = get<{ id: string }>("SELECT id FROM regions WHERE world_id = ? AND x = ? AND y = ?", who.world_id, region.x, region.y);
  if (!row) return undefined;
  return get<{ id: string; name: string }>("SELECT id, name FROM npcs WHERE region_id = ? ORDER BY shop ASC, rowid LIMIT 1", row.id);
}

async function plantQuest(
  step: StepRow,
  giver: { id: string; name: string },
  chain: { kind: string; edge: string; dest_world: string; world_id: string },
  worldId: string,
): Promise<void> {
  const hero = player()?.name || get<{ hero_name: string }>("SELECT hero_name FROM worlds WHERE id = ?", chain.world_id)?.hero_name || "";
  const target = resolveTarget(step, chain, worldId);
  const gold = step.template === "boss" && chain.kind === "main" && step.note.includes("final") ? 0 : 8;
  const picked = gold ? pickQuestReward(chain.world_id) : { item: null, qty: 1 };
  const person =
    step.template === "visit" || step.template === "talk" || step.template === "deliver"
      ? reservedName(step.reserved_npc)
      : "";
  const item = step.template === "deliver" ? step.target_name : "";
  const say = draftSay({
    template: step.template,
    giver: giver.name,
    place: target.name,
    person,
    item,
    player: hero,
    reward: "",
    edge: chain.edge,
  });
  const id = nid();
  run(
    `INSERT INTO quests (id, giver_id, template, target_ref, target_name, count_need, count_have, status, reward_gold, reward_item, reward_qty, phrase, say, brief, allow_betray, chain_id, chain_step, chain_kind, world_id, edge, gives_key)
     VALUES (?, ?, ?, ?, ?, 1, 0, 'offered', ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
    id,
    giver.id,
    step.template,
    target.ref,
    target.name,
    gold,
    picked.item,
    picked.qty,
    step.note.slice(0, 40),
    say,
    "",
    step.chain_id,
    step.step,
    chain.kind,
    chain.world_id,
    chain.edge,
    step.note.includes("key") ? 1 : 0,
  );
  if (step.template === "visit" && step.reserved_npc) {
    run("UPDATE quests SET turnin_id = ? WHERE id = ?", step.reserved_npc, id);
  }
  if (step.note.includes("tutorial-back")) {
    const guideId = get<{ guide_id: string }>("SELECT guide_id FROM worlds WHERE id = ?", worldId)?.guide_id ?? "";
    if (guideId) run("UPDATE quests SET turnin_id = ? WHERE id = ?", guideId, id);
  }
  if (step.note.includes("tutorial-buy")) {
    const buy = get<{ id: string; name: string }>("SELECT id, name FROM items WHERE world_id = ? AND note = 'tutorial-buy' LIMIT 1", chain.world_id);
    const receiver = reservedName(step.reserved_npc) || t("brief.receiver");
    const named = player()?.name ? shown("player", 1) : "";
    const you = named ? t("say.you", { name: named }) : "";
    const goods = buy?.id ? shown("items", buy.id) : buy?.name || t("brief.item");
    run(
      "UPDATE quests SET say = ?, phrase = ? WHERE id = ?",
      t("say.deliver", { you, item: goods, person: receiver }),
      "tutorial-kit",
      id,
    );
  }
  if (step.note.includes("tutorial-pay")) {
    run("UPDATE quests SET phrase = ? WHERE id = ?", "tutorial-pay", id);
  }
  const stored = get<QuestRow>("SELECT * FROM quests WHERE id = ?", id);
  if (stored) run("UPDATE quests SET brief = ? WHERE id = ?", liveBrief(stored), id);
  run("UPDATE chain_steps SET offered = 1, giver_id = ? WHERE id = ?", giver.id, step.id);
  const draft = get<{ say: string }>("SELECT say FROM quests WHERE id = ?", id)?.say || say;
  const spoken = await polishSay(giver.id, draft, [target.name, person, item]);
  if (spoken !== draft) run("UPDATE quests SET say = ? WHERE id = ?", spoken, id);
  if (spoken) journal(spoken, player()?.steps ?? 0);
}

function resolveTarget(step: StepRow, chain: { dest_world: string; world_id: string; edge: string }, worldId: string): { ref: string; name: string } {
  if (step.template === "cross") return { ref: chain.edge, name: edgeWord(chain.edge) };
  if (step.template === "talk") return { ref: step.reserved_npc, name: step.target_name };
  if (step.template === "deliver") {
    const itemId = step.target_ref || get<{ id: string }>("SELECT id FROM items WHERE world_id = ? AND kind = 'trade' LIMIT 1", chain.world_id)?.id || "";
    return { ref: `${itemId}|${step.reserved_npc}`, name: step.target_name };
  }
  const dest = step.note.includes("dest") && chain.dest_world ? chain.dest_world : worldId;
  const region = get<{ id: string; name: string }>(
    "SELECT id, name FROM regions WHERE world_id = ? AND x = ? AND y = ?",
    dest,
    step.at_x,
    step.at_y,
  );
  return { ref: region?.id ?? "", name: (region?.id ? shown("regions", region.id) : "") || region?.name || step.target_name || t("brief.there") };
}

export function bindDestSteps(destWorld: string, landing: { x: number; y: number }): void {
  const cells = all<{ x: number; y: number; id: string; generated: number; name: string }>(
    "SELECT id, x, y, generated, name FROM regions WHERE world_id = ? ORDER BY y, x",
    destWorld,
  );
  if (!cells.length) return;
  const incoming = all<{ id: string }>(
    "SELECT id FROM chains WHERE dest_world = ? AND kind = 'cross' AND done = 0",
    destWorld,
  );
  for (const chain of incoming) {
    const steps = all<StepRow>(
      "SELECT * FROM chain_steps WHERE chain_id = ? AND giver_x < 0 ORDER BY step",
      chain.id,
    );
    steps.forEach((step, index) => {
      const giver = index === 0 ? landing : cells[index % cells.length] ?? landing;
      const at = cells[(index + 1) % cells.length] ?? landing;
      run(
        "UPDATE chain_steps SET giver_x = ?, giver_y = ?, at_x = ?, at_y = ? WHERE id = ?",
        giver.x,
        giver.y,
        at.x,
        at.y,
        step.id,
      );
      if (!step.reserved_npc || !step.target_name) return;
      const exists = get<{ id: string }>(
        "SELECT id FROM threads WHERE reserved_npc = ? AND world_id = ?",
        step.reserved_npc,
        destWorld,
      );
      if (!exists) {
        run(
          `INSERT INTO threads (id, world_id, template, note, reserved_npc, target_ref, target_name, at_x, at_y, used)
           VALUES (?, ?, 'talk', ?, ?, '', ?, ?, ?, 1)`,
          nid(),
          destWorld,
          JSON.stringify({ personName: step.target_name }),
          step.reserved_npc,
          step.target_name,
          at.x,
          at.y,
        );
      }
      placeReserved(destWorld, at.x, at.y, step.reserved_npc, step.target_name);
    });
  }
}

export async function settleCrossWalk(fromWorld: string, edge: string): Promise<void> {
  const quests = all<QuestRow>(
    `SELECT * FROM quests WHERE chain_kind = 'cross' AND template = 'cross' AND edge = ? AND world_id = ? AND status = 'active'`,
    edge,
    fromWorld,
  );
  for (const quest of quests) {
    run("UPDATE quests SET status = 'done', count_have = count_need WHERE id = ?", quest.id);
    await advanceChain({ ...quest, status: "done", count_have: quest.count_need });
  }
}

function bindReserved(worldId: string, region: { x: number; y: number }): void {
  bindDestSteps(worldId, region);
  const steps = all<StepRow>(
    "SELECT * FROM chain_steps WHERE reserved_npc != '' AND (at_x = ? AND at_y = ? OR giver_x = ? AND giver_y = ?)",
    region.x,
    region.y,
    region.x,
    region.y,
  );
  for (const step of steps) {
    const chain = get<{ dest_world: string; world_id: string }>("SELECT dest_world, world_id FROM chains WHERE id = ?", step.chain_id);
    if (!chain) continue;
    const host = chain.dest_world === worldId ? chain.dest_world : chain.world_id;
    if (host !== worldId) continue;
    if (!step.reserved_npc || !step.target_name) continue;
    placeReserved(worldId, step.at_x, step.at_y, step.reserved_npc, step.target_name);
  }
}

function placeReserved(worldId: string, x: number, y: number, id: string, name: string): void {
  if (get<{ id: string }>("SELECT id FROM npcs WHERE id = ?", id)) return;
  const region = get<{ id: string; generated: number; tiles: string; biome: string }>(
    "SELECT id, generated, tiles, biome FROM regions WHERE world_id = ? AND x = ? AND y = ?",
    worldId,
    x,
    y,
  );
  if (!region?.generated || !region.tiles || !name) return;
  const tiles = parseGrid(region.tiles);
  const used = new Set(
    [
      ...all<{ x: number; y: number }>("SELECT x, y FROM npcs WHERE region_id = ?", region.id),
      ...all<{ x: number; y: number }>("SELECT x, y FROM props WHERE region_id = ?", region.id),
      ...all<{ x: number; y: number }>("SELECT x, y FROM monsters WHERE region_id = ?", region.id),
    ].map((cell) => `${cell.x},${cell.y}`),
  );
  for (let row = 0; row < tiles.length; row += 1) {
    for (let col = 0; col < (tiles[row]?.length ?? 0); col += 1) {
      if (tiles[row]?.[col] === "+" || used.has(`${col},${row}`)) continue;
      run(
        `INSERT INTO npcs (id, region_id, x, y, name, role, voice, cares, never, public_line, shop, stock, sex, age, look)
         VALUES (?, ?, ?, ?, ?, '', '', '', '', '', 0, '[]', '', '', '')`,
        id,
        region.id,
        col,
        row,
        name,
      );
      return;
    }
  }
}

async function offerCasual(worldId: string, region: { x: number; y: number }): Promise<void> {
  const people = all<{ id: string; name: string }>(
    `SELECT npcs.id AS id, npcs.name AS name FROM npcs
     JOIN regions ON regions.id = npcs.region_id
     WHERE regions.world_id = ? AND regions.x = ? AND regions.y = ?
     ORDER BY npcs.shop ASC, npcs.rowid`,
    worldId,
    region.x,
    region.y,
  );
  if (!people.length) return;
  const busy = get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM quests WHERE status = 'active' AND chain_kind != 'main'",
  )?.n ?? 0;
  if (busy >= 8) return;
  const biome = get<{ biome: string }>(
    "SELECT biome FROM regions WHERE world_id = ? AND x = ? AND y = ?",
    worldId,
    region.x,
    region.y,
  )?.biome ?? "";
  const mainDone = Boolean(get<{ done: number }>("SELECT done FROM chains WHERE world_id = ? AND kind = 'main'", worldId)?.done);
  const quota = biome === "town" ? (mainDone ? 6 : 3) : biome === "village" ? (mainDone ? 4 : 2) : 1;
  const already = get<{ n: number }>(
    `SELECT COUNT(*) AS n FROM quests
     JOIN npcs ON npcs.id = quests.giver_id
     JOIN regions ON regions.id = npcs.region_id
     WHERE regions.world_id = ? AND regions.x = ? AND regions.y = ?
       AND quests.chain_kind = '' AND quests.status IN ('offered', 'active')`,
    worldId,
    region.x,
    region.y,
  )?.n ?? 0;
  if (already >= quota) return;
  const room = Math.max(0, quota - already);
  const hero = player()?.name || "";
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
    "SELECT id, template, note, reserved_npc, target_ref, target_name, at_x, at_y FROM threads WHERE world_id = ? AND used = 0 AND template != 'boss'",
    worldId,
  );
  let offered = 0;
  let cursor = 0;
  for (const thread of threads) {
    if (offered >= room) break;
    const note = JSON.parse(thread.note || "{}") as { line?: string; giverX?: number; giverY?: number; itemId?: string; personName?: string; after?: number };
    if (note.after && !mainDone) continue;
    if (!note.after && mainDone && (biome === "town" || biome === "village") && already + offered >= (biome === "town" ? 3 : 2)) {
      // 主线完成后优先放和剧情有关的。
    }
    if (note.giverX !== region.x || note.giverY !== region.y) continue;
    if (mainDone && (biome === "town" || biome === "village") && !note.after && already >= (biome === "town" ? 3 : 2)) continue;
    const giver = people[cursor % people.length];
    cursor += 1;
    if (!giver) continue;
    const targetRef = thread.template === "deliver"
      ? `${note.itemId || thread.target_ref}|${thread.reserved_npc}`
      : thread.template === "talk"
        ? thread.reserved_npc
        : regionIdAt(worldId, thread.at_x, thread.at_y);
    const gold = 8;
    const picked = pickQuestReward(worldId);
    const place = thread.template === "talk" || thread.template === "deliver" || thread.template === "visit"
      ? regionNameAt(worldId, thread.at_x, thread.at_y)
      : thread.target_name;
    const person = note.personName || reservedName(thread.reserved_npc) || (thread.template === "deliver" ? "" : thread.target_name);
    const item = thread.template === "deliver" ? thread.target_name : "";
    const say = draftSay({
      template: thread.template,
      giver: giver.name,
      place,
      person,
      item,
      player: hero,
      reward: "",
    });
    const id = nid();
    run(
      `INSERT INTO quests (id, giver_id, template, target_ref, target_name, count_need, count_have, status, reward_gold, reward_item, reward_qty, phrase, say, brief, allow_betray)
       VALUES (?, ?, ?, ?, ?, 1, 0, 'offered', ?, ?, ?, ?, ?, ?, 0)`,
      id,
      giver.id,
      thread.template,
      targetRef,
      thread.template === "visit" ? place : thread.target_name,
      gold,
      picked.item,
      picked.qty,
      (note.line || thread.target_name).slice(0, 40),
      say,
      "",
    );
    if (thread.template === "visit" && thread.reserved_npc) {
      run("UPDATE quests SET turnin_id = ? WHERE id = ?", thread.reserved_npc, id);
    }
    const stored = get<QuestRow>("SELECT * FROM quests WHERE id = ?", id);
    if (stored) run("UPDATE quests SET brief = ? WHERE id = ?", liveBrief(stored), id);
    run("UPDATE threads SET used = 1 WHERE id = ?", thread.id);
    offered += 1;
    const draft = questSaySafe(id);
    const spoken = await polishSay(giver.id, draft, [place, person, item]);
    if (spoken && spoken !== draft) run("UPDATE quests SET say = ? WHERE id = ?", spoken, id);
    if (spoken) journal(spoken, player()?.steps ?? 0);
  }
}

function questSaySafe(id: string): string {
  return get<{ say: string }>("SELECT say FROM quests WHERE id = ?", id)?.say ?? "";
}

function giveFinalKey(worldId: string): void {
  const keyId = get<{ final_key_id: string }>("SELECT final_key_id FROM worlds WHERE id = ?", worldId)?.final_key_id ?? "";
  if (!keyId) return;
  addItem(keyId, 1);
  const name = get<{ name: string }>("SELECT name FROM items WHERE id = ?", keyId)?.name;
  if (name) journal(t("log.got", { name }), player()?.steps ?? 0);
}

function mainStepsDone(worldId: string): number {
  return get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM quests WHERE world_id = ? AND chain_kind = 'main' AND status = 'done'",
    worldId,
  )?.n ?? 0;
}

function teaching(worldId: string, mainDone: number): boolean {
  return firstWorldOf(worldId) && mainDone < 6;
}

function writeChain(worldId: string, kind: ChainKind, length: number, edge: string, steps: StepDraft[]): void {
  const id = nid();
  run(
    "INSERT INTO chains (id, world_id, kind, length, edge, dest_world, done) VALUES (?, ?, ?, ?, ?, '', 0)",
    id,
    worldId,
    kind,
    steps.length,
    edge,
  );
  steps.forEach((step, index) => {
    run(
      `INSERT INTO chain_steps (id, chain_id, world_id, step, template, giver_id, giver_x, giver_y, at_x, at_y, reserved_npc, target_name, target_ref, note, offered)
       VALUES (?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
      nid(),
      id,
      worldId,
      index + 1,
      step.template,
      step.giverX,
      step.giverY,
      step.atX,
      step.atY,
      step.reserved,
      step.targetName,
      step.targetRef,
      step.note,
    );
  });
}

function buildMainSteps(
  start: Cell,
  cells: Cell[],
  spots: Cell[],
  homes: Home[],
  people: Person[],
  item: { id: string; name: string } | undefined,
  tutorial: boolean,
): StepDraft[] {
  const steps: StepDraft[] = [];
  let personAt = 0;
  let here = start;
  const takePerson = () => people[personAt++ % Math.max(1, people.length)];
  if (tutorial) {
    const second = takePerson();
    const third = takePerson();
    steps.push(fillStep("visit", start, start, second, item, "tutorial"));
    steps.push(fillStep("kill", start, start, second, item, "tutorial"));
    steps.push(fillStep("rest", start, start, second, item, "tutorial-pay"));
    steps.push(fillStep("deliver", start, start, third, item, "tutorial-buy"));
    steps.push(fillStep("visit", start, start, undefined, item, "tutorial-back"));
    const out = nearestCell(start, cells.filter((cell) => dist(cell, start) >= 1 && dist(cell, start) <= 2)) ?? start;
    steps.push(fillStep("visit", start, out, takePerson(), item, "leave"));
    here = out;
  }
  const towns = cells.filter((cell) => cell.biome === "town").sort(byCoord);
  const villages = cells.filter((cell) => cell.biome === "village").sort(byCoord);
  const needVillage = Math.ceil(villages.length / 2);
  const cover: Cell[] = [];
  for (const town of towns) {
    cover.push(town);
    if (hashSeed(`${town.x},${town.y}:main2`) % 2 === 0) cover.push(town);
  }
  villages.slice(0, needVillage).forEach((village) => cover.push(village));
  const mid = homes.filter((home) => home.boss_role !== "final").sort((a, b) => dist(a, start) - dist(b, start));
  const last = homes.find((home) => home.boss_role === "final") ?? homes[homes.length - 1];
  let midAt = 0;
  let fillAt = 0;
  const unused = cover.filter((cell) => !(cell.x === start.x && cell.y === start.y));
  while (unused.length) {
    const next = nearestCell(here, unused) ?? unused[0];
    if (!next) break;
    unused.splice(unused.findIndex((cell) => cell.x === next.x && cell.y === next.y), 1);
    here = walkToward(steps, here, next, cells, takePerson, item, "");
    const kind = FILL[fillAt % FILL.length] ?? "visit";
    fillAt += 1;
    const step = fillStep(kind, here, next, takePerson(), item, "");
    steps.push(step);
    here = step.template === "visit" || step.template === "deliver" ? next : here;
    if (midAt < mid.length && fillAt % 3 === 0) {
      const home = mid[midAt++];
      if (home) {
        here = walkToward(steps, here, home, cells, takePerson, item, "mid");
        steps.push(bossStep(here, home, "mid"));
        here = home;
      }
    }
  }
  while (midAt < mid.length) {
    const home = mid[midAt++];
    if (!home) break;
    here = walkToward(steps, here, home, cells, takePerson, item, "mid");
    steps.push(bossStep(here, home, "mid"));
    here = home;
  }
  if (last) {
    here = walkToward(steps, here, last, cells, takePerson, item, "key");
    const keyStep = fillStep("visit", here, last, takePerson(), item, "key");
    steps.push(keyStep);
    steps.push(bossStep(last, last, "final"));
  }
  return steps.length ? steps : [fillStep("visit", start, start, takePerson(), item, "")];
}

function buildSideSteps(
  start: Cell,
  cells: Cell[],
  spots: Cell[],
  home: Home,
  people: Person[],
  salt: number,
  item: { id: string; name: string } | undefined,
): StepDraft[] {
  const steps: StepDraft[] = [];
  let personAt = salt;
  const takePerson = () => people[personAt++ % Math.max(1, people.length)];
  let here = nearestCell(home, spots.filter((cell) => dist(cell, home) <= 2)) ?? start;
  const nodes = cells
    .filter((cell) => cell.biome !== "wild" && dist(cell, home) <= 3)
    .sort((a, b) => dist(a, home) - dist(b, home))
    .slice(0, 3);
  for (const node of nodes) {
    here = walkToward(steps, here, node, cells, takePerson, item, "side");
    const kind = FILL[(steps.length + salt) % FILL.length] ?? "visit";
    const step = fillStep(kind, here, node, takePerson(), item, "side");
    steps.push(step);
    here = node;
  }
  here = walkToward(steps, here, home, cells, takePerson, item, "side");
  steps.push(bossStep(here, home, "side"));
  while (steps.length < 4) {
    const at = nearestCell(here, spots.filter((cell) => dist(cell, here) <= 2)) ?? home;
    steps.splice(steps.length - 1, 0, fillStep("visit", here, at, takePerson(), item, "side"));
    here = at;
  }
  return steps;
}

function walkToward(
  steps: StepDraft[],
  from: Cell,
  to: Cell,
  cells: Cell[],
  takePerson: () => Person | undefined,
  item: { id: string; name: string } | undefined,
  tag: string,
): Cell {
  let here = from;
  let guard = 0;
  while (dist(here, to) > 2 && guard < 24) {
    guard += 1;
    const next = stepToward(here, to, cells);
    if (!next || (next.x === here.x && next.y === here.y)) break;
    if (next.biome === "wild" || dist(here, to) > 2) {
      steps.push(fillStep("visit", here, next, takePerson(), item, tag || "relay"));
    }
    here = next;
  }
  return here;
}

function stepToward(from: Cell, to: Cell, cells: Cell[]): Cell | undefined {
  const options = cells.filter((cell) => dist(cell, from) === 1);
  options.sort((a, b) => dist(a, to) - dist(b, to) || byCoord(a, b));
  return options[0];
}

function nearestCell(from: Cell, pool: Cell[]): Cell | undefined {
  return [...pool].sort((a, b) => dist(a, from) - dist(b, from) || byCoord(a, b))[0];
}

function buildCrossSteps(
  length: number,
  start: Cell,
  spots: Cell[],
  people: Person[],
  edge: string,
  salt: number,
): StepDraft[] {
  const steps: StepDraft[] = [];
  const giver = spots[salt % spots.length] ?? start;
  steps.push({
    template: "cross",
    giverX: giver.x,
    giverY: giver.y,
    atX: giver.x,
    atY: giver.y,
    reserved: "",
    targetName: edgeWord(edge),
    targetRef: "",
    note: `cross:${edge}`,
  });
  for (let index = 2; index <= length; index += 1) {
    const kind = index === length ? "talk" : FILL[index % FILL.length] ?? "visit";
    const person = people[(index + salt) % Math.max(1, people.length)];
    steps.push({
      template: kind === "deliver" ? "talk" : kind,
      giverX: -1,
      giverY: -1,
      atX: 0,
      atY: 0,
      reserved: person?.id ?? "",
      targetName: person?.name ?? "",
      targetRef: "",
      note: "dest",
    });
  }
  return steps;
}

function bossSlots(length: number, midCount: number): number[] {
  if (midCount <= 0) return [];
  if (midCount === 1) return [Math.max(4, Math.floor(length / 2))];
  return [Math.max(4, Math.floor(length / 3)), Math.max(7, Math.floor((length * 2) / 3))];
}

function bossStep(giver: Cell, home: Home | undefined, tag: string): StepDraft {
  return {
    template: "boss",
    giverX: giver.x,
    giverY: giver.y,
    atX: home?.x ?? giver.x,
    atY: home?.y ?? giver.y,
    reserved: "",
    targetName: home ? regionName(home) : t("brief.there"),
    targetRef: "",
    note: tag,
  };
}

function fillStep(
  kind: string,
  giver: Cell,
  at: Cell,
  person: Person | undefined,
  item: { id: string; name: string } | undefined,
  tag: string,
): StepDraft {
  if ((kind === "talk" || kind === "deliver" || kind === "visit") && !person) kind = kind === "visit" ? "visit" : "visit";
  if (kind === "deliver" && !item) kind = "visit";
  if (kind === "rest") {
    return {
      template: "rest",
      giverX: giver.x,
      giverY: giver.y,
      atX: at.x,
      atY: at.y,
      reserved: "",
      targetName: regionName(at),
      targetRef: "",
      note: tag,
    };
  }
  return {
    template: kind,
    giverX: giver.x,
    giverY: giver.y,
    atX: at.x,
    atY: at.y,
    reserved: kind === "talk" || kind === "deliver" || kind === "visit" ? person?.id ?? "" : "",
    targetName: kind === "talk" ? person?.name ?? "" : kind === "deliver" ? item?.name ?? "" : regionName(at),
    targetRef: kind === "deliver" ? item?.id ?? "" : "",
    note: tag,
  };
}

function reservedName(id: string): string {
  if (!id) return "";
  return (
    shown("npcs", id) ||
    get<{ name: string }>("SELECT name FROM npcs WHERE id = ?", id)?.name ||
    get<{ target_name: string }>("SELECT target_name FROM threads WHERE reserved_npc = ? AND target_name != '' LIMIT 1", id)?.target_name ||
    ""
  );
}

function regionName(cell: { x: number; y: number; name?: string; id?: string }): string {
  if (cell.id) return shown("regions", cell.id) || cell.name || t("brief.there");
  if (cell.name) return cell.name;
  return t("brief.there");
}

function refreshStepPlaces(worldId: string): void {
  const steps = all<StepRow>("SELECT * FROM chain_steps WHERE world_id = ?", worldId);
  for (const step of steps) {
    if (step.template !== "visit" && step.template !== "kill" && step.template !== "boss" && step.template !== "rest") continue;
    const name = regionNameAt(worldId, step.at_x, step.at_y);
    if (name && name !== t("brief.there")) run("UPDATE chain_steps SET target_name = ? WHERE id = ?", name, step.id);
  }
}

function syncReservedPlaces(worldId: string): void {
  const steps = all<StepRow>(
    "SELECT * FROM chain_steps WHERE world_id = ? AND reserved_npc != '' ORDER BY step",
    worldId,
  );
  const placed = new Set<string>();
  for (const step of steps) {
    if (step.giver_x < 0) {
      run("DELETE FROM threads WHERE world_id = ? AND reserved_npc = ?", worldId, step.reserved_npc);
      continue;
    }
    if (placed.has(step.reserved_npc)) continue;
    placed.add(step.reserved_npc);
    run(
      "UPDATE threads SET at_x = ?, at_y = ? WHERE world_id = ? AND reserved_npc = ?",
      step.at_x,
      step.at_y,
      worldId,
      step.reserved_npc,
    );
  }
}

async function nameNeeded(
  worldId: string,
  cells: Array<{ x: number; y: number; biome?: string }>,
  brief: { name: string; tone: string; truths: string[] },
  pitch: string,
): Promise<void> {
  const pending: Array<{ x: number; y: number; biome: string }> = [];
  const seen = new Set<string>();
  for (const cell of cells) {
    const key = `${cell.x},${cell.y}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const row = get<{ name: string; biome: string }>("SELECT name, biome FROM regions WHERE world_id = ? AND x = ? AND y = ?", worldId, cell.x, cell.y);
    if (!row?.name) pending.push({ x: cell.x, y: cell.y, biome: row?.biome || cell.biome || "wild" });
  }
  if (!pending.length) return;
  const names = await nameBatch(ctx(pitch, brief), pending.map((cell) => ({ kind: "region" as const, hint: cell.biome })));
  pending.forEach((cell, index) => {
    run("UPDATE regions SET name = ? WHERE world_id = ? AND x = ? AND y = ?", (names[index] || "").slice(0, 32), worldId, cell.x, cell.y);
  });
}

type Person = { id: string; name: string };

async function reservePeople(
  worldId: string,
  spots: Cell[],
  brief: { name: string; tone: string; truths: string[] },
  pitch: string,
  count: number,
): Promise<Person[]> {
  const names = await nameBatch(
    ctx(pitch, brief),
    Array.from({ length: count }, (_, index) => ({ kind: "person" as const, hint: t("hint.roadPerson", { n: index + 1 }) })),
  );
  return names.map((name, index) => {
    const id = nid();
    const at = spots[index % Math.max(1, spots.length)] ?? spots[0];
    const clean = (name || "").slice(0, 24);
    if (at && clean) {
      run(
        `INSERT INTO threads (id, world_id, template, note, reserved_npc, target_ref, target_name, at_x, at_y, used)
         VALUES (?, ?, 'talk', ?, ?, '', ?, ?, ?, 1)`,
        nid(),
        worldId,
        JSON.stringify({ personName: clean }),
        id,
        clean,
        at.x,
        at.y,
      );
    }
    return { id, name: clean };
  }).filter((row) => row.name);
}

function spreadCells(cells: Cell[], start: Cell): Cell[] {
  const towns = cells.filter((cell) => cell.biome === "town").sort(byCoord);
  const villages = cells.filter((cell) => cell.biome === "village").sort(byCoord);
  const wilds = cells.filter((cell) => cell.biome === "wild").sort(byCoord);
  const mixed = [...towns, ...villages, ...wilds];
  return mixed.length ? mixed : [start];
}

export function pickQuestReward(worldId: string): { item: string | null; qty: number } {
  const kitDone = get<{ id: string }>(
    "SELECT id FROM quests WHERE world_id = ? AND phrase LIKE '%tutorial-kit%' AND status = 'done' LIMIT 1",
    worldId,
  );
  if (firstWorldOf(worldId) && !kitDone) return { item: nextFood(worldId), qty: 1 };
  const roll = Math.floor(Math.random() * 24);
  if (roll < 8) {
    const token = tokenOf(worldId);
    if (token) return { item: token, qty: 2 + (roll % 3) };
  }
  if (roll < 10) {
    const key = spareKey(worldId);
    if (key) return { item: key, qty: 1 };
  }
  if (roll < 13) {
    const gear = ordinaryGear(worldId);
    if (gear) return { item: gear, qty: 1 };
  }
  return { item: nextFood(worldId), qty: 1 };
}

function nextFood(worldId: string): string | null {
  const foods = all<{ id: string }>("SELECT id FROM items WHERE world_id = ? AND kind = 'food' AND (note = '' OR note IS NULL) ORDER BY rowid", worldId);
  if (!foods.length) return null;
  const used = get<{ n: number }>(
    "SELECT COUNT(*) AS n FROM quests WHERE reward_item IN (SELECT id FROM items WHERE world_id = ? AND kind = 'food')",
    worldId,
  )?.n ?? 0;
  return foods[used % foods.length]?.id ?? null;
}

function tokenOf(worldId: string): string | null {
  return get<{ id: string }>("SELECT id FROM items WHERE world_id = ? AND note = 'token' LIMIT 1", worldId)?.id ?? null;
}

function spareKey(worldId: string): string | null {
  const finalId = get<{ final_key_id: string }>("SELECT final_key_id FROM worlds WHERE id = ?", worldId)?.final_key_id ?? "";
  const keys = all<{ id: string }>(
    `SELECT items.id AS id FROM items
     JOIN key_locks ON key_locks.item_id = items.id AND key_locks.world_id = items.world_id
     WHERE items.world_id = ? AND items.kind = 'key' AND items.id != ?`,
    worldId,
    finalId,
  );
  return keys.find((key) => !hasItem(key.id))?.id ?? null;
}

function ordinaryGear(worldId: string): string | null {
  const rows = all<{ id: string }>(
    "SELECT id FROM items WHERE world_id = ? AND kind IN ('weapon', 'armor', 'trinket') AND note = '' ORDER BY rowid",
    worldId,
  );
  if (!rows.length) return null;
  return rows[Math.floor(Math.random() * rows.length)]?.id ?? null;
}

async function polishSay(giverId: string, draft: string, must: string[]): Promise<string> {
  if (!draft || !llmReady()) return draft;
  const npc = get<{ name: string; role: string; voice: string; cares: string; never: string }>(
    "SELECT name, role, voice, cares, never FROM npcs WHERE id = ?",
    giverId,
  );
  if (!npc) return draft;
  const needed = must.map((name) => name.trim()).filter((name) => name && name !== t("brief.host") && name !== t("brief.receiver"));
  const data = await completeJsonSoft(
    currentLang() === "en"
      ? "Rewrite this request in the speaker's own voice. Keep it one short sentence. Keep every required name. Do not add a reward, do not invent names, and do not change what is asked. Write in English. Return only JSON: {\"say\":\"\"}."
      : "把这句拜托改成这个人自己会说的话。一句，短。必须保留列出的名字。不要加报酬，不要新编人名地名，不要改要办的事。只返回 JSON：{\"say\":\"\"}。",
    currentLang() === "en"
      ? `Speaker: ${shown("npcs", giverId) || npc.name}, ${npc.role}. Voice: ${npc.voice}. Cares: ${npc.cares}. Never: ${npc.never}\nKeep these names: ${needed.join(", ") || "none"}\nDraft: ${draft}`
      : `说话的人：${shown("npcs", giverId) || npc.name}，${npc.role}。口气：${npc.voice}。在意：${npc.cares}。绝不：${npc.never}\n必须保留：${needed.join("、") || "无"}\n底稿：${draft}`,
  );
  const line = data && typeof data === "object" ? text((data as { say?: unknown }).say, "") : "";
  if (!line || /给你|获得|新任务|任务完成|give you|quest complete/i.test(line)) return draft;
  if (needed.some((name) => !line.includes(name))) return draft;
  return line.slice(0, 80);
}

function regionIdAt(worldId: string, x: number, y: number): string {
  return get<{ id: string }>("SELECT id FROM regions WHERE world_id = ? AND x = ? AND y = ?", worldId, x, y)?.id ?? "";
}

function regionNameAt(worldId: string, x: number, y: number): string {
  const id = regionIdAt(worldId, x, y);
  return (id ? shown("regions", id) : "") || t("brief.there");
}

function ctx(pitch: string, brief: { tone: string; truths: string[] }): NameContext {
  return { pitch, tone: brief.tone, truths: brief.truths };
}

function dist(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function byCoord(a: Cell, b: Cell): number {
  return a.y - b.y || a.x - b.x;
}

type StepRow = {
  id: string;
  chain_id: string;
  world_id: string;
  step: number;
  template: string;
  giver_id: string;
  giver_x: number;
  giver_y: number;
  at_x: number;
  at_y: number;
  reserved_npc: string;
  target_name: string;
  target_ref: string;
  note: string;
  offered: number;
};


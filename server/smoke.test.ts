import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeDatabase, initDatabase } from "./db.ts";
import { all, get, run } from "./db.ts";
import { act, ensureTutorialGold, move, startGame } from "./play.ts";
import { generateRegion } from "./worldgen.ts";
import { llmReady } from "./llm.ts";
import { addItem, player, quotePrice, shelfFloor } from "./util.ts";
import { buildView } from "./view.ts";
import { bindVisitReceivers, pickQuestReward } from "./chain.ts";

test("shop prices follow the purse and stay above zero", () => {
  assert.equal(quotePrice(shelfFloor("weapon", 0, true), 0, true), 80);
  assert.equal(quotePrice(shelfFloor("weapon", 0, true), 20, true), 80);
  assert.equal(quotePrice(shelfFloor("food", 0, true), 20, true), 24);
  assert.equal(quotePrice(shelfFloor("weapon", 0, true), 160, true), 160);
  assert.equal(quotePrice(shelfFloor("food", 0, true), 160, true), 48);
  assert.equal(quotePrice(shelfFloor("weapon", 200, true), 160, true), 400);
  assert.ok(quotePrice(shelfFloor("armor", 0, false), 0, false) >= 1);
});

test("an offline world can be entered and walked", async () => {
  const file = path.join(os.tmpdir(), `verge-${process.pid}.sqlite`);
  fs.rmSync(file, { force: true });
  process.env.GAME_DB = file;
  assert.equal(initDatabase(), true);
  await startGame("盐与灯塔的海边");
  const who = player();
  assert.ok(who?.world_id);
  assert.ok(who?.name);
  assert.equal(who?.mode, "talk");
  const startView = buildView();
  assert.equal(startView.hint, null);
  assert.ok(startView.talk);
  assert.ok(startView.quests.every((quest) => quest.brief && quest.say));
  assert.ok(!startView.map.flat().some((cell) => cell.ch === "!" || cell.ch === "?" || cell.ch === "i"));
  const guide = get<{ guide_id: string }>("SELECT guide_id FROM worlds WHERE id = ?", who?.world_id);
  assert.ok(guide?.guide_id);
  const names = all<{ name: string }>("SELECT name FROM regions WHERE world_id = ?", who?.world_id).map((row) => row.name);
  assert.ok(names.length > 0);
  const here = get<{ name: string; generated: number }>(
    "SELECT name, generated FROM regions WHERE world_id = ? AND x = ? AND y = ?",
    who?.world_id,
    who?.rx,
    who?.ry,
  );
  assert.ok(here?.name);
  assert.equal(here?.generated, 1);
  assert.ok(names.some((name) => name.length === 0));
  const homes = all<{ biome: string; boss_home: number }>(
    "SELECT biome, boss_home FROM regions WHERE world_id = ? AND boss_home = 1",
    who?.world_id,
  );
  assert.ok(homes.length >= 3 && homes.length <= 5);
  const biomes = new Set(homes.map((row) => row.biome));
  if (homes.length >= 3) {
    assert.ok(biomes.has("town") && biomes.has("village") && biomes.has("wild"));
  }
  const people = all<{ name: string }>(
    "SELECT npcs.name AS name FROM npcs JOIN regions ON regions.id = npcs.region_id WHERE regions.world_id = ?",
    who?.world_id,
  );
  const spring = get<{ name: string }>(
    `SELECT props.name AS name FROM props
     JOIN regions ON regions.id = props.region_id
     WHERE regions.world_id = ? AND regions.x = ? AND regions.y = ? AND props.heals = 1`,
    who?.world_id,
    who?.rx,
    who?.ry,
  );
  assert.ok(spring?.name);
  const foods = all<{ heal: number }>("SELECT heal FROM items WHERE world_id = ? AND kind = 'food'", who?.world_id);
  assert.ok(foods.length > 0);
  assert.ok(foods.every((row) => row.heal >= 10 && row.heal <= 40));
  assert.equal(who?.max_hp, 100);
  assert.equal(who?.hp, 100);
  assert.equal(who?.gold, 20);
  const shop = get<{ stock: string; stock_hold: number }>(
    `SELECT npcs.stock AS stock, npcs.stock_hold AS stock_hold
     FROM npcs JOIN regions ON regions.id = npcs.region_id
     WHERE regions.world_id = ? AND npcs.shop = 1 LIMIT 1`,
    who?.world_id,
  );
  if (shop) {
    assert.equal(shop.stock_hold, 0);
    const rows = JSON.parse(shop.stock) as Array<{ id: string; price: number }>;
    assert.ok(rows.length > 0);
    for (const row of rows) {
      const own = get<{ price: number; kind: string }>("SELECT price, kind FROM items WHERE id = ?", row.id);
      assert.ok(own);
      assert.equal(row.price, quotePrice(shelfFloor(own.kind, own.price, true), 20, true));
    }
  }
  assert.ok(who?.skill_a_name && who.skill_b_name && who.charge_name);
  assert.notEqual(who?.skill_a_effect, who?.skill_b_effect);
  const startKinds = all<{ size: string }>("SELECT size FROM monster_kinds WHERE world_id = ?", who?.world_id);
  if (!startKinds.length) {
    const wild = get<{ x: number; y: number }>(
      "SELECT x, y FROM regions WHERE world_id = ? AND biome != 'town' AND generated = 0 ORDER BY y, x LIMIT 1",
      who?.world_id,
    );
    assert.ok(wild);
    await generateRegion(who?.world_id ?? "", wild?.x ?? 0, wild?.y ?? 0);
  }
  const kinds = all<{ size: string; name: string }>("SELECT size, name FROM monster_kinds WHERE world_id = ?", who?.world_id);
  assert.equal(kinds.filter((row) => row.size === "normal").length, 3);
  assert.equal(kinds.filter((row) => row.size === "large").length, 1);
  assert.ok(kinds.every((row) => row.name.length > 0));
  const weapons = all<{ power: number; durability: number; affix: string; note: string }>(
    "SELECT power, durability, affix, note FROM items WHERE world_id = ? AND kind = 'weapon'",
    who?.world_id,
  );
  const plain = weapons.filter((row) => !row.affix && row.note !== "tutorial-kit");
  assert.ok(plain.length >= 2);
  assert.ok(plain.every((row) => row.power >= 24 && row.power <= 40 && row.durability >= 16 && row.durability <= 24));
  if (!llmReady()) assert.deepEqual(plain.map((row) => row.power).sort(), [28, 36]);
  const gear = all<{ durability: number }>(
    "SELECT durability FROM items WHERE world_id = ? AND kind IN ('weapon', 'armor', 'trinket')",
    who?.world_id,
  );
  assert.ok(gear.length >= 4);
  assert.ok(gear.every((row) => row.durability >= 16 && row.durability <= 24));
  const rare = get<{ affix: string; affix_name: string; price: number }>(
    "SELECT affix, affix_name, price FROM items WHERE world_id = ? AND price = 200",
    who?.world_id,
  );
  assert.ok(rare?.affix_name);
  assert.ok(rare?.affix === "skill" || rare?.affix === "curse" || rare?.affix === "steady");
  const roles = all<{ boss_role: string }>(
    "SELECT boss_role FROM regions WHERE world_id = ? AND boss_home = 1",
    who?.world_id,
  );
  const mainRoles = roles.filter((row) => row.boss_role === "main" || row.boss_role === "final");
  const sideRoles = roles.filter((row) => row.boss_role === "side");
  assert.equal(roles.filter((row) => row.boss_role === "final").length, 1);
  if (homes.length === 3) {
    assert.equal(mainRoles.length, 2);
    assert.equal(sideRoles.length, 1);
  } else {
    assert.equal(mainRoles.length, 3);
    assert.equal(sideRoles.length, homes.length - 3);
  }
  const startBiome = get<{ biome: string }>(
    "SELECT biome FROM regions WHERE world_id = ? AND x = ? AND y = ?",
    who?.world_id,
    who?.rx,
    who?.ry,
  );
  assert.equal(startBiome?.biome, "village");
  const savedStart = get<{ start_x: number; start_y: number }>("SELECT start_x, start_y FROM worlds WHERE id = ?", who?.world_id);
  assert.equal(savedStart?.start_x, who?.rx);
  assert.equal(savedStart?.start_y, who?.ry);
  const startPeople = all<{ id: string }>(
    "SELECT npcs.id AS id FROM npcs JOIN regions ON regions.id = npcs.region_id WHERE regions.world_id = ? AND regions.x = ? AND regions.y = ?",
    who?.world_id,
    who?.rx,
    who?.ry,
  );
  assert.ok(startPeople.length >= 4);
  const startShop = get<{ id: string }>(
    "SELECT npcs.id AS id FROM npcs JOIN regions ON regions.id = npcs.region_id WHERE regions.world_id = ? AND regions.x = ? AND regions.y = ? AND npcs.shop = 1",
    who?.world_id,
    who?.rx,
    who?.ry,
  );
  assert.ok(startShop?.id);
  const startFoes = all<{ id: string; hp: number; dmg: number; gold_max: number; max_mp: number; boss: number }>(
    "SELECT monsters.id AS id, monsters.hp AS hp, monsters.dmg AS dmg, monsters.gold_max AS gold_max, monsters.max_mp AS max_mp, monsters.boss AS boss FROM monsters JOIN regions ON regions.id = monsters.region_id WHERE regions.world_id = ? AND regions.x = ? AND regions.y = ?",
    who?.world_id,
    who?.rx,
    who?.ry,
  );
  assert.ok(startFoes.length >= 1);
  const startNormals = startFoes.filter((row) => !row.boss);
  assert.ok(startNormals.length >= 1);
  assert.ok(startNormals.every((row) => row.max_mp <= 0 && row.hp <= 36 && row.dmg <= 8 && row.gold_max <= 6));
  const startShelf = get<{ stock: string }>(
    "SELECT stock FROM npcs WHERE id = ?",
    startShop?.id,
  );
  const startRows = JSON.parse(startShelf?.stock || "[]") as Array<{ id: string }>;
  const rareShop = get<{ id: string }>("SELECT id FROM items WHERE world_id = ? AND note = 'rare-shop'", who?.world_id);
  assert.ok(rareShop?.id);
  assert.ok(startRows.every((row) => row.id !== rareShop?.id));
  const token = get<{ id: string; name: string }>("SELECT id, name FROM items WHERE world_id = ? AND note = 'token'", who?.world_id);
  assert.ok(token?.id && token.name);
  const foodsPlain = all<{ id: string }>("SELECT id FROM items WHERE world_id = ? AND kind = 'food' AND note = '' ORDER BY rowid", who?.world_id);
  assert.ok(foodsPlain.length >= 2);
  const firstFood = pickQuestReward(who?.world_id ?? "");
  assert.ok(foodsPlain.some((row) => row.id === firstFood.item));
  assert.equal(firstFood.qty, 1);
  run(
    `INSERT INTO quests (id, giver_id, template, target_ref, target_name, count_need, count_have, status, reward_gold, reward_item, phrase, say, brief, allow_betray, world_id)
     VALUES ('food-rotate', ?, 'visit', '', '那里', 1, 0, 'done', 8, ?, 'rotate', 'rotate', '', 0, ?)`,
    guide?.guide_id,
    firstFood.item,
    who?.world_id,
  );
  const secondFood = pickQuestReward(who?.world_id ?? "");
  assert.ok(foodsPlain.some((row) => row.id === secondFood.item));
  assert.notEqual(secondFood.item, firstFood.item);
  run("DELETE FROM quests WHERE id = 'food-rotate'");
  const openingSay = get<{ say: string }>("SELECT say FROM quests WHERE chain_kind = 'main' AND chain_step = 1")?.say ?? "";
  assert.doesNotMatch(openingSay, /事成之后/);
  const buyItem = get<{ id: string; price: number }>("SELECT id, price FROM items WHERE world_id = ? AND note = 'tutorial-buy'", who?.world_id);
  assert.ok(buyItem?.id);
  assert.equal(buyItem?.price, 24);
  const kit = all<{ kind: string }>("SELECT kind FROM items WHERE world_id = ? AND note = 'tutorial-kit'", who?.world_id);
  assert.deepEqual(kit.map((row) => row.kind).sort(), ["armor", "trinket", "weapon"]);
  const teach = all<{ template: string; note: string }>(
    "SELECT template, note FROM chain_steps WHERE world_id = ? AND chain_id = (SELECT id FROM chains WHERE world_id = ? AND kind = 'main') ORDER BY step LIMIT 6",
    who?.world_id,
    who?.world_id,
  );
  assert.deepEqual(
    teach.map((row) => row.template),
    ["visit", "kill", "rest", "deliver", "visit", "visit"],
  );
  const mainChain = get<{ length: number }>("SELECT length FROM chains WHERE world_id = ? AND kind = 'main'", who?.world_id);
  assert.ok(mainChain && mainChain.length >= 12);
  const towns = all<{ x: number; y: number }>("SELECT x, y FROM regions WHERE world_id = ? AND biome = 'town'", who?.world_id);
  const villages = all<{ x: number; y: number }>("SELECT x, y FROM regions WHERE world_id = ? AND biome = 'village'", who?.world_id);
  const mainPlaces = all<{ giver_x: number; giver_y: number; at_x: number; at_y: number }>(
    "SELECT giver_x, giver_y, at_x, at_y FROM chain_steps WHERE world_id = ? AND chain_id = (SELECT id FROM chains WHERE world_id = ? AND kind = 'main')",
    who?.world_id,
    who?.world_id,
  );
  const used = new Set(mainPlaces.flatMap((row) => [`${row.giver_x},${row.giver_y}`, `${row.at_x},${row.at_y}`]));
  assert.ok(towns.every((town) => used.has(`${town.x},${town.y}`)));
  assert.ok(villages.filter((village) => used.has(`${village.x},${village.y}`)).length >= Math.ceil(villages.length / 2));
  const sideChains = all<{ length: number }>("SELECT length FROM chains WHERE world_id = ? AND kind = 'side'", who?.world_id);
  assert.equal(sideChains.length, sideRoles.length);
  assert.ok(sideChains.every((row) => row.length < (mainChain?.length ?? 0) && row.length >= 4));
  const crossChains = all<{ id: string }>("SELECT id FROM chains WHERE world_id = ? AND kind = 'cross'", who?.world_id);
  assert.ok(crossChains.length >= 2 && crossChains.length <= 4);
  const keys = all<{ id: string }>("SELECT id FROM items WHERE world_id = ? AND kind = 'key'", who?.world_id);
  assert.ok(keys.length >= 3);
  const finalKey = get<{ final_key_id: string }>("SELECT final_key_id FROM worlds WHERE id = ?", who?.world_id);
  assert.ok(finalKey?.final_key_id);
  const questRare = get<{ id: string }>("SELECT id FROM items WHERE world_id = ? AND note = 'rare-quest'", who?.world_id);
  assert.equal(questRare, undefined);
  const firstMain = get<{ status: string; say: string; brief: string; giver_id: string; template: string }>(
    "SELECT status, say, brief, giver_id, template FROM quests WHERE chain_kind = 'main' AND chain_step = 1",
  );
  assert.equal(firstMain?.status, "offered");
  assert.equal(firstMain?.giver_id, guide?.guide_id);
  assert.equal(firstMain?.template, "visit");
  assert.ok(firstMain?.say);
  assert.ok(firstMain?.brief);
  assert.equal(get<{ id: string }>("SELECT id FROM quests WHERE template = 'boss' AND chain_kind = 'main' AND chain_step = 1"), undefined);
  assert.equal(startView.quests.length, 1);
  assert.equal(startView.quests[0]?.spine, true);
  assert.equal(startView.quests[0]?.hereWorld, true);
  assert.equal(startView.quests[0]?.done, false);
  assert.ok(startView.atlasRim);
  assert.equal(startView.atlas.find((cell) => cell.here)?.ch, "*");
  assert.equal(startView.atlas.filter((cell) => cell.ch === "*").length, 1);
  const deliver = get<{ target_ref: string }>(
    "SELECT target_ref FROM chain_steps WHERE world_id = ? AND template = 'deliver' LIMIT 1",
    who?.world_id,
  );
  assert.ok(deliver?.target_ref);
  const visitStep = get<{ reserved_npc: string; at_x: number; at_y: number }>(
    "SELECT reserved_npc, at_x, at_y FROM chain_steps WHERE world_id = ? AND template = 'visit' AND reserved_npc != '' LIMIT 1",
    who?.world_id,
  );
  assert.ok(visitStep?.reserved_npc);
  await generateRegion(who?.world_id ?? "", visitStep?.at_x ?? 0, visitStep?.at_y ?? 0);
  bindVisitReceivers();
  const dest = get<{ id: string }>(
    "SELECT id FROM regions WHERE world_id = ? AND x = ? AND y = ?",
    who?.world_id,
    visitStep?.at_x,
    visitStep?.at_y,
  );
  const host = get<{ id: string }>("SELECT id FROM npcs WHERE id = ?", visitStep?.reserved_npc);
  assert.ok(dest?.id);
  assert.ok(host?.id);
  run(
    `INSERT INTO quests (id, giver_id, template, target_ref, target_name, count_need, count_have, status, reward_gold, reward_item, phrase, say, brief, allow_betray, turnin_id)
     VALUES ('visit-local', ?, 'visit', ?, '那里', 1, 1, 'active', 8, NULL, '去看看', '去看看', '', 0, ?)`,
    firstMain?.giver_id,
    dest?.id,
    visitStep?.reserved_npc,
  );
  run("UPDATE player SET mode = 'talk', focus_id = ? WHERE id = 1", firstMain?.giver_id);
  await act("turnin:visit-local");
  assert.equal(get<{ status: string }>("SELECT status FROM quests WHERE id = 'visit-local'")?.status, "active");
  run("UPDATE player SET mode = 'talk', focus_id = ? WHERE id = 1", visitStep?.reserved_npc);
  await act("turnin:visit-local");
  assert.equal(get<{ status: string }>("SELECT status FROM quests WHERE id = 'visit-local'")?.status, "done");
  run("UPDATE player SET mode = 'explore', focus_id = NULL WHERE id = 1");
  const shopNpc = get<{ id: string; stock: string }>(
    `SELECT npcs.id AS id, npcs.stock AS stock
     FROM npcs JOIN regions ON regions.id = npcs.region_id
     WHERE regions.world_id = ? AND npcs.shop = 1 LIMIT 1`,
    who?.world_id,
  );
  if (shopNpc) {
    const listed = JSON.parse(shopNpc.stock) as Array<{ id: string; kind: string }>;
    const sold = listed.find((row) => row.kind === "weapon" || row.kind === "armor" || row.kind === "trinket");
    assert.ok(sold);
    run("UPDATE player SET gold = 5000, mode = 'talk', focus_id = ? WHERE id = 1", shopNpc.id);
    await act(`buy:${sold.id}`);
    await act(`buy:${sold.id}`);
    const copies = all<{ id: string; durability: number }>(
      "SELECT items.id AS id, items.durability AS durability FROM inventory JOIN items ON items.id = inventory.item_id WHERE items.note = 'copy'",
    );
    assert.equal(copies.length, 2);
    assert.notEqual(copies[0]?.id, copies[1]?.id);
    assert.ok(copies.every((row) => row.durability >= 16 && row.durability <= 24));
    const template = get<{ durability: number }>("SELECT durability FROM items WHERE id = ?", sold.id);
    assert.equal(template?.durability, copies[0]?.durability);
    run("UPDATE items SET durability = 0 WHERE id = ?", copies[0]?.id);
    run("DELETE FROM inventory WHERE item_id = ?", copies[0]?.id);
    await act(`buy:${sold.id}`);
    const again = all<{ durability: number }>(
      "SELECT items.durability AS durability FROM inventory JOIN items ON items.id = inventory.item_id WHERE items.note = 'copy'",
    );
    assert.equal(again.length, 2);
    assert.ok(again.every((row) => row.durability >= 16));
    run("UPDATE player SET mode = 'explore', focus_id = NULL WHERE id = 1");
  }
  const otherVillage = villages.find((row) => row.x !== who?.rx || row.y !== who?.ry);
  if (otherVillage) {
    await generateRegion(who?.world_id ?? "", otherVillage.x, otherVillage.y);
    const villageShop = get<{ stock: string }>(
      `SELECT npcs.stock AS stock
       FROM npcs JOIN regions ON regions.id = npcs.region_id
       WHERE regions.world_id = ? AND regions.x = ? AND regions.y = ? AND npcs.shop = 1 LIMIT 1`,
      who?.world_id,
      otherVillage.x,
      otherVillage.y,
    );
    if (villageShop) {
      const listed = JSON.parse(villageShop.stock) as Array<{ id: string }>;
      assert.ok(listed.every((row) => row.id !== rareShop?.id));
    }
  }
  const town = towns[0];
  assert.ok(town);
  await generateRegion(who?.world_id ?? "", town?.x ?? 0, town?.y ?? 0);
  const collector = get<{ id: string }>(
    "SELECT npcs.id AS id FROM npcs JOIN regions ON regions.id = npcs.region_id WHERE regions.world_id = ? AND npcs.collector = 1",
    who?.world_id,
  );
  assert.ok(collector?.id);
  const townShop = get<{ id: string; stock: string }>(
    `SELECT npcs.id AS id, npcs.stock AS stock
     FROM npcs JOIN regions ON regions.id = npcs.region_id
     WHERE regions.world_id = ? AND regions.x = ? AND regions.y = ? AND npcs.shop = 1 LIMIT 1`,
    who?.world_id,
    town?.x,
    town?.y,
  );
  if (townShop) {
    const listed = JSON.parse(townShop.stock) as Array<{ id: string }>;
    const rareListed = listed.filter((row) => row.id === rareShop?.id);
    assert.ok(rareListed.length <= 1);
    if (rareListed.length) {
      run("UPDATE player SET mode = 'talk', focus_id = ? WHERE id = 1", townShop.id);
      const townView = buildView();
      const rareBuy = townView.actions.find((action) => action.id === `buy:${rareShop?.id}`);
      assert.equal(rareBuy?.rare, true);
      assert.match(rareBuy?.label ?? "", /稀有|rare/i);
      run("UPDATE player SET mode = 'explore', focus_id = NULL WHERE id = 1");
    }
  }
  const buyQuestItem = buyItem?.id ?? "";
  run(
    `INSERT INTO quests (id, giver_id, template, target_ref, target_name, count_need, count_have, status, reward_gold, reward_item, phrase, say, brief, allow_betray, world_id)
     VALUES ('tutorial-buy-gold', ?, 'deliver', ?, '货', 1, 0, 'offered', 8, NULL, 'tutorial-kit', '买', '', 0, ?)`,
    guide?.guide_id,
    `${buyQuestItem}|${guide?.guide_id}`,
    who?.world_id,
  );
  run("UPDATE player SET gold = 5 WHERE id = 1");
  ensureTutorialGold();
  assert.ok((player()?.gold ?? 0) >= 24);
  run("DELETE FROM quests WHERE id = 'tutorial-buy-gold'");
  run("UPDATE player SET gold = 20 WHERE id = 1");
  run(
    `INSERT INTO quests (id, giver_id, template, target_ref, target_name, count_need, count_have, status, reward_gold, reward_item, phrase, say, brief, allow_betray, world_id)
     VALUES ('kit-done', ?, 'deliver', '', '货', 1, 1, 'done', 8, NULL, 'tutorial-kit', 'kit', '', 0, ?)`,
    guide?.guide_id,
    who?.world_id,
  );
  let mixed = false;
  let tokenQty = 0;
  for (let i = 0; i < 48; i += 1) {
    const picked = pickQuestReward(who?.world_id ?? "");
    if (picked.item && !foodsPlain.some((row) => row.id === picked.item)) mixed = true;
    if (picked.item === token?.id) tokenQty = Math.max(tokenQty, picked.qty);
  }
  assert.equal(mixed, true);
  assert.ok(tokenQty >= 2);
  run("DELETE FROM quests WHERE id = 'kit-done'");
  addItem(token?.id ?? "", 99);
  run("UPDATE player SET mode = 'talk', focus_id = ? WHERE id = 1", collector?.id);
  await act("exchange");
  assert.equal(get<{ qty: number }>("SELECT qty FROM inventory WHERE item_id = ?", token?.id)?.qty, 99);
  addItem(token?.id ?? "", 1);
  await act("exchange");
  assert.equal(get<{ qty: number }>("SELECT qty FROM inventory WHERE item_id = ?", token?.id), undefined);
  const traded = get<{ id: string }>(
    "SELECT inventory.item_id AS id FROM inventory JOIN items ON items.id = inventory.item_id WHERE items.note = 'copy' AND items.name = ?",
    get<{ name: string }>("SELECT name FROM items WHERE id = ?", rareShop?.id)?.name,
  );
  assert.ok(traded?.id);
  addItem(token?.id ?? "", 100);
  await act("exchange");
  assert.equal(get<{ qty: number }>("SELECT qty FROM inventory WHERE item_id = ?", token?.id)?.qty, 100);
  run("UPDATE player SET mode = 'explore', focus_id = NULL WHERE id = 1");
  assert.ok(people.length > 0);
  assert.ok(people.every((row) => row.name.length > 0));
  const relations = get<{ relations: string }>(
    "SELECT relations FROM npcs WHERE relations != '[]' AND relations != '' LIMIT 1",
  );
  if (relations) {
    const linked = JSON.parse(relations.relations) as Array<{ id: string; of: string }>;
    const other = linked[0];
    assert.ok(other?.id);
    const stored = other.of === "item"
      ? get<{ name: string }>("SELECT name FROM items WHERE id = ?", other.id)
      : get<{ name: string }>("SELECT name FROM npcs WHERE id = ?", other.id);
    assert.ok(stored?.name);
  }
  let guard = 0;
  while (guard < 24) {
    guard += 1;
    const before = player();
    if (!before) break;
    if (before.mode === "combat") {
      await act("attack");
      continue;
    }
    const spot = `${before.world_id}:${before.rx},${before.ry},${before.x},${before.y}`;
    await move("e");
    const after = player();
    if (`${after?.world_id}:${after?.rx},${after?.ry},${after?.x},${after?.y}` === spot) await move("s");
  }
  const end = player();
  assert.ok(end);
  assert.ok(end.hp >= 1);
  closeDatabase();
  fs.rmSync(file, { force: true });
});

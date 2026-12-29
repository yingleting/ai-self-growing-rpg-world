import { completeJsonSoft, llmReady } from "./llm.ts";
import { all, get } from "./db.ts";
import { currentLang, t } from "./i18n.ts";
import { player } from "./util.ts";
import { glyphLegendText } from "./hints.ts";
import { liveBrief, questSay, spineBrief, type QuestRow } from "./quest.ts";
import { shown } from "./shown.ts";

export async function answerHelp(question: string): Promise<string> {
  const who = player();
  const q = question.trim();
  if (!q) return t("help.askEmpty");
  if (/符号|字符|这个.*(是什么|什么意思)|图例|glyph|legend|symbol/i.test(q)) {
    return `${t("help.glyphsLead")}\n${glyphLegendText()}`;
  }
  if (!llmReady()) return offlineHelp(q);
  const known = knownFacts();
  const lang = currentLang();
  const data = await completeJsonSoft(
    lang === "en"
      ? "Answer only from the known facts below, about how to play or what this game already knows. If unknown, say it is not known yet. Do not invent new place, person, or item names, and do not reveal places not yet visited or seen. Explain map glyphs from the given list. Write in English. Return only JSON: {\"say\":\"\"}."
      : "只根据下面已经知道的事回答玩家怎么玩、或本局已经知道的内容。不知道就说还不知道。不要编新的地名、人名、物品名，不要透露还没去过、还没看见的地方。地图符号按给出的对照解释。只返回 JSON：{\"say\":\"\"}。",
    lang === "en"
      ? `Question: ${q}\nName: ${who?.name ? shown("player", 1) : "you"}\nKnown:\n${known}\nGlyphs:\n${glyphLegendText()}`
      : `问题：${q}\n称呼：${who?.name ? shown("player", 1) : "你"}\n已知：\n${known}\n符号对照：\n${glyphLegendText()}`,
  );
  const say = data && typeof data === "object" ? String((data as { say?: unknown }).say ?? "").trim() : "";
  return say.slice(0, 200) || offlineHelp(q);
}

function offlineHelp(q: string): string {
  if (/走路|怎么走| wasd|walk|move/i.test(q)) return t("help.offlineWalk");
  if (/任务|quest/i.test(q)) return t("help.offlineQuest");
  if (/打架|战斗|招式|fight|combat|skill/i.test(q)) return t("help.offlineFight");
  if (/主线|大事|main/i.test(q)) return t("help.offlineMain");
  return t("help.offlineElse");
}

function knownFacts(): string {
  const who = player();
  if (!who?.world_id) return t("help.noWorld");
  const world = get<{ name: string; tone: string }>("SELECT name, tone FROM worlds WHERE id = ?", who.world_id);
  const here = get<{ id: string; name: string }>(
    "SELECT id, name FROM regions WHERE world_id = ? AND x = ? AND y = ?",
    who.world_id,
    who.rx,
    who.ry,
  );
  const seen = all<{ id: string; name: string; sighting: string }>(
    "SELECT id, name, sighting FROM regions WHERE world_id = ? AND (sighting != '' OR generated = 1) AND name != ''",
    who.world_id,
  );
  const people = all<{ id: string; name: string; role: string }>(
    `SELECT npcs.id AS id, npcs.name AS name, npcs.role AS role FROM npcs
     JOIN regions ON regions.id = npcs.region_id
     WHERE regions.world_id = ? AND regions.generated = 1`,
    who.world_id,
  );
  const quests = all<QuestRow>("SELECT * FROM quests");
  const bag = all<{ id: string; name: string }>(
    "SELECT items.id AS id, items.name AS name FROM inventory JOIN items ON items.id = inventory.item_id",
  );
  const lang = currentLang();
  if (lang === "en") {
    return [
      `World: ${shown("worlds", who.world_id) || world?.name || ""}`,
      `Tone: ${world?.tone || ""}`,
      `Here: ${here?.id ? shown("regions", here.id) : ""}`,
      `Visited: ${seen.map((row) => (row.sighting ? `${shown("regions", row.id)} (${row.sighting})` : shown("regions", row.id))).join("; ") || t("help.few")}`,
      `People met: ${people.map((row) => (row.role ? `${shown("npcs", row.id)} (${row.role})` : shown("npcs", row.id))).join(", ") || t("help.none")}`,
      `Main: ${spineBrief(who.world_id, quests)}`,
      `Matters: ${quests.map((quest) => `${liveBrief(quest)} Said: ${questSay(quest)}`).join(" / ") || t("help.none")}`,
      `Bag: ${bag.map((row) => shown("items", row.id)).join(", ") || t("help.emptyBag")}`,
    ].join("\n");
  }
  return [
    `世界：${shown("worlds", who.world_id) || world?.name || ""}`,
    `调子：${world?.tone || ""}`,
    `所在：${here?.id ? shown("regions", here.id) : ""}`,
    `去过：${seen.map((row) => (row.sighting ? `${shown("regions", row.id)}（${row.sighting}）` : shown("regions", row.id))).join("；") || t("help.few")}`,
    `见过的人：${people.map((row) => (row.role ? `${shown("npcs", row.id)}（${row.role}）` : shown("npcs", row.id))).join("、") || t("help.none")}`,
    `主线：${spineBrief(who.world_id, quests)}`,
    `事情：${quests.map((quest) => `${liveBrief(quest)} 原话：${questSay(quest)}`).join(" / ") || t("help.none")}`,
    `行囊：${bag.map((row) => shown("items", row.id)).join("、") || t("help.emptyBag")}`,
  ].join("\n");
}

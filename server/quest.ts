import { get } from "./db.ts";
import { t } from "./i18n.ts";
import { shown } from "./shown.ts";
import { hasItem } from "./util.ts";

export type QuestRow = {
  id: string;
  giver_id: string;
  template: string;
  target_ref: string;
  target_name: string;
  count_need: number;
  count_have: number;
  status: string;
  reward_gold: number;
  reward_item: string | null;
  reward_qty?: number;
  phrase: string;
  say: string;
  brief: string;
  allow_betray: number;
  chain_id?: string;
  chain_step?: number;
  chain_kind?: string;
  world_id?: string;
  edge?: string;
  gives_key?: number;
  turnin_id?: string;
};

export function questSay(quest: QuestRow): string {
  return (quest.say || quest.phrase || quest.target_name).trim();
}

export function questReady(quest: QuestRow, focus: string | null): boolean {
  if (quest.status !== "active") return false;
  if (quest.template === "deliver") {
    const [itemId, receiver] = quest.target_ref.split("|");
    return focus === receiver && Boolean(itemId) && hasItem(itemId);
  }
  if (quest.template === "visit") {
    return Boolean(quest.turnin_id) && focus === quest.turnin_id && quest.count_have >= quest.count_need;
  }
  return focus === quest.giver_id && quest.count_have >= quest.count_need;
}

export function questCanTurn(quest: QuestRow): boolean {
  if (quest.status !== "active") return false;
  if (quest.template === "deliver") {
    const itemId = quest.target_ref.split("|")[0] ?? "";
    return Boolean(itemId) && hasItem(itemId);
  }
  return quest.count_have >= quest.count_need;
}

export function questStatusLabel(quest: QuestRow): string {
  if (quest.status === "offered") return t("quest.offered");
  if (quest.status === "done") return t("quest.done");
  if (quest.status === "active" && questCanTurn(quest)) return t("quest.ready");
  if (quest.status === "active") return t("quest.active");
  return quest.status;
}

export function liveBrief(quest: QuestRow): string {
  const giver = npcName(quest.giver_id);
  const reward = rewardText(quest);
  if (quest.template === "visit") {
    const place = displayPlace(quest) || t("brief.there");
    const host = personName(quest.turnin_id) || t("brief.host");
    const done = quest.count_have >= quest.count_need;
    const progress = done ? t("brief.visitDone", { host }) : t("brief.visitWait");
    return t("brief.visit", { place, host, progress, reward });
  }
  if (quest.template === "kill") {
    const place = displayPlace(quest) || t("brief.there");
    const done = quest.count_have >= quest.count_need;
    const progress = done ? t("brief.killDone", { giver: giver || t("brief.giver") }) : t("brief.killWait");
    return t("brief.kill", { place, progress, reward });
  }
  if (quest.template === "talk") {
    const person = npcName(quest.target_ref) || quest.target_name || t("brief.person");
    const place = npcPlace(quest.target_ref);
    const done = quest.count_have >= quest.count_need;
    const where = place ? t("brief.talkWhere", { place, person }) : t("brief.talkFind", { person });
    const progress = done ? t("brief.talkDone", { giver: giver || t("brief.giver") }) : t("brief.talkWait");
    return t("brief.talk", { where, progress, reward });
  }
  if (quest.template === "deliver") {
    const [itemId, receiverId] = quest.target_ref.split("|");
    const item = itemName(itemId) || quest.target_name || t("brief.item");
    const receiver = npcName(receiverId) || t("brief.receiver");
    const held = itemId && hasItem(itemId) ? t("brief.held") : t("brief.unheld");
    const buy = itemId && isTutorialBuy(itemId) ? t("brief.deliverBuy", { item }) : "";
    return t("brief.deliver", { buy, item, receiver, held, reward });
  }
  if (quest.template === "rest") {
    const place = displayPlace(quest) || t("brief.here");
    const done = quest.count_have >= quest.count_need;
    const progress = done ? t("brief.restDone", { giver: giver || t("brief.giver") }) : t("brief.restWait");
    return t("brief.rest", { place, progress, reward });
  }
  if (quest.template === "boss") {
    const place = displayPlace(quest) || t("brief.there");
    const done = quest.count_have >= quest.count_need;
    const progress = done ? t("brief.killDone", { giver: giver || t("brief.giver") }) : t("brief.killWait");
    const lock = quest.chain_kind === "main" && isFinalBossRegion(quest.target_ref) ? t("brief.bossLock") : "";
    return t("brief.boss", { place, lock, progress, reward });
  }
  if (quest.template === "cross") {
    const dir = quest.target_name || t("brief.beyond");
    const done = quest.count_have >= quest.count_need;
    const progress = done ? t("brief.crossDone") : t("brief.crossWait");
    return t("brief.cross", { dir, progress, reward });
  }
  const old = (quest.brief || quest.phrase || quest.target_name).trim();
  return old ? `${old}${reward}` : reward.trim();
}

export function spineBrief(worldId: string, quests: QuestRow[]): string {
  const done = get<{ goal_done: string }>("SELECT goal_done FROM worlds WHERE id = ?", worldId)?.goal_done?.trim();
  const main = quests.filter((quest) => quest.chain_kind === "main" && quest.world_id === worldId);
  if (main.some((quest) => quest.template === "boss" && quest.status === "done" && isFinalBossRegion(quest.target_ref))) {
    return done || t("brief.done");
  }
  const current = main.find((quest) => quest.status === "offered" || quest.status === "active");
  if (current) {
    if (current.status === "offered") {
      const guide = npcName(current.giver_id);
      return guide ? t("brief.listen", { guide, brief: liveBrief(current) }) : liveBrief(current);
    }
    return liveBrief(current);
  }
  const hold = get<{ main_hold: number; guide_quest: string }>("SELECT main_hold, guide_quest FROM worlds WHERE id = ?", worldId);
  if (hold?.main_hold) {
    const lead = quests.find((quest) => quest.id === hold.guide_quest);
    return lead ? liveBrief(lead) : t("brief.hold");
  }
  const legacy = quests.find((quest) => quest.template === "boss" && !quest.chain_id);
  if (legacy?.status === "done") return done || t("brief.done");
  if (!legacy || legacy.status === "offered") {
    const guide = npcName(legacy?.giver_id || guideId(worldId));
    return guide ? t("brief.listenOnly", { guide }) : t("brief.listenGuide");
  }
  return liveBrief(legacy);
}

export function nextHint(quests: QuestRow[]): string {
  const open = quests.filter((quest) => quest.chain_kind !== "main" && quest.template !== "boss" && (quest.status === "offered" || quest.status === "active"));
  const ready = open.find((quest) => questCanTurn(quest));
  const active = open.find((quest) => quest.status === "active");
  const offered = open.find((quest) => quest.status === "offered");
  const pick = ready ?? active ?? offered;
  return pick ? liveBrief(pick) : "";
}

export function draftSay(input: {
  template: string;
  giver: string;
  place: string;
  person: string;
  item: string;
  player: string;
  reward: string;
  edge?: string;
}): string {
  const you = input.player ? t("say.you", { name: input.player }) : "";
  if (input.template === "visit") return t("say.visit", { you, place: input.place, person: input.person || t("brief.host") });
  if (input.template === "kill") return t("say.kill", { you, place: input.place });
  if (input.template === "talk") {
    const place = input.place ? t("say.talkPlace", { place: input.place }) : "";
    return t("say.talk", { you, person: input.person, place });
  }
  if (input.template === "deliver") return t("say.deliver", { you, item: input.item, person: input.person || t("brief.receiver") });
  if (input.template === "rest") return t("say.rest", { you, place: input.place });
  if (input.template === "boss") return t("say.boss", { you, place: input.place });
  if (input.template === "cross") return t("say.cross", { you, place: input.place || t("brief.beyond") });
  return t("say.other", { you });
}

export function draftReward(gold: number, itemId: string | null, qty = 1): string {
  const item = itemName(itemId);
  const count = Math.max(1, qty);
  if (gold > 0 && item && count > 1) return t("reward.bothCount", { gold, n: count, item });
  if (gold > 0 && item) return t("reward.both", { gold, item });
  if (gold > 0) return t("reward.gold", { gold });
  if (item && count > 1) return t("reward.count", { n: count, item });
  if (item) return t("reward.item", { item });
  if (itemId) return t("reward.thing");
  return "";
}

function rewardText(quest: QuestRow): string {
  if (quest.phrase.includes("tutorial-pay")) return t("brief.payBuy");
  const pay = draftReward(quest.reward_gold, quest.reward_item, quest.reward_qty ?? 1);
  if (!pay) {
    if (quest.template === "boss" && quest.chain_kind === "main") return t("brief.payItem");
    return "";
  }
  return t("brief.pay", { pay });
}

function isFinalBossRegion(regionId: string): boolean {
  if (!regionId) return false;
  return get<{ boss_role: string }>("SELECT boss_role FROM regions WHERE id = ?", regionId)?.boss_role === "final";
}

function npcName(id: string | null | undefined): string {
  if (!id) return "";
  return shown("npcs", id);
}

function personName(id: string | null | undefined): string {
  if (!id) return "";
  return (
    npcName(id) ||
    get<{ target_name: string }>("SELECT target_name FROM threads WHERE reserved_npc = ? AND target_name != '' LIMIT 1", id)?.target_name ||
    ""
  );
}

function itemName(id: string | null | undefined): string {
  if (!id) return "";
  return shown("items", id);
}

function isTutorialBuy(id: string): boolean {
  return get<{ note: string }>("SELECT note FROM items WHERE id = ?", id)?.note === "tutorial-buy";
}

function regionName(id: string): string {
  if (!id) return "";
  return shown("regions", id);
}

function displayPlace(quest: QuestRow): string {
  return regionName(quest.target_ref) || quest.target_name;
}

function npcPlace(id: string): string {
  if (!id) return "";
  const regionId = get<{ region_id: string }>("SELECT region_id FROM npcs WHERE id = ?", id)?.region_id ?? "";
  return regionName(regionId);
}

function guideId(worldId: string): string {
  return get<{ guide_id: string }>("SELECT guide_id FROM worlds WHERE id = ?", worldId)?.guide_id ?? "";
}

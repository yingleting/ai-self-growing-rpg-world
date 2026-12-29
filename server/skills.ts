import type { Lang } from "./lang.ts";

export const SKILLS = {
  talk: "先看提示里已经给出的身份、经历和事实。没有的事就说没听说过。两到四句，像这个人，不要像旁白。不要承认自己是人工智能。不要从对话里变出背包里没有的东西，也不要宣布任务已经完成。",
  npc: "不要起名。名字只用清单里已经有的。写身份、口气和在意的事。每个人再写 sex（男或女）、age（少年、青年、中年、年老之一）、look（一两句能看见的外貌，不要写心理）。条件只许用结仇、持有物品、开锁、完成任务、打倒有名字的怪。不要写怪物。人数必须和清单一致。",
  prop: "不要起名。名字只用清单里已经有的。只写可交互物的固定回复。不能写成可以自由聊天。若这格预定了锁，锁着的回复要说出清单里那把钥匙的名字。",
  monster: "不要起名。名字只用清单里已经有的。只写凶性和刷新。不要写到城镇。刷新步数野外用 24 到 60，村庄用 40 到 90。若这格预定了钥匙，掉落必须是清单里的那一件。",
  quest: "不要起新名字，也不要另编目标。人或东西的名字只用已经在表里的。只把这件事用说话人的口吻说出来。",
  sighting: "只用已经发生的事收成一两句见闻。不要写玩家还没遇见的事。",
  name: "只起名，不起别的。名字必须从给出的世界观里长出来，不要换成另一套地方或另一批人。城镇短名带城或市，村庄带镇，野外不要带城或镇。人名两到三字。数量、顺序和清单一致，不要重名。只返回 JSON：{\"names\":[...]}。",
  bond: "只写关系，不写坐标。关系由这个世界观自己决定，不要一律写成亲人。朋友、仇人、宠物、被惦记的东西，或其他说得通的关系都可以，彼此不要重复。每段要有 bond（这层关系的叫法）、a（这边的人是什么样）、b（另一边是什么样）、form（person、pet、thing 三选一）、say（当众能说的一句，对方名字用 {other}）、wronged（玩家对不起另一边时这边会说的一句）、cares（另一边出事这边会不会当真，true 或 false）、mark（双方都能看见的一个短特征，没有就空字符串。若是亲戚，两边用同一个，跟着这个世界的调子，不要写死成某一种族）。写 2 到 4 段。只返回 JSON：{\"bonds\":[...]}。",
} as const;

const SKILLS_EN = {
  talk: "Read the identity, history, and facts already given. If something is not there, say you have not heard of it. Two to four sentences, in this person's voice, not a narrator. Do not admit to being an AI. Do not invent bag items that are not there, and do not declare a quest finished. Write in English.",
  npc: "Do not invent names. Use only names already on the list. Write role, voice, and what they care about. For each person also write sex (male or female), age (youth, young, middle, or old), and look (one or two visible traits, no inner thoughts). Conditions may only use feud, holding an item, unlocking, finishing a quest, or knocking down a named monster. Do not write monsters. The count must match the list. Write in English.",
  prop: "Do not invent names. Use only names already on the list. Write fixed replies for the usable object. It cannot become free chat. If this cell has a lock, the locked reply must name the key from the list. Write in English.",
  monster: "Do not invent names. Use only names already on the list. Write ferocity and respawn. Do not place them in towns. Respawn steps: wild 24 to 60, village 40 to 90. If this cell has a key, the drop must be that item from the list. Write in English.",
  quest: "Do not invent new names or a different goal. Use only people and things already in the tables. Speak this matter in the speaker's voice. Write in English.",
  sighting: "Turn only what already happened into one or two sentences of sighting. Do not write what the player has not met. Write in English.",
  name: "Only give names. Names must grow from the given world, not another land or another people. Town names may end in Town or City, villages in Village, wild places should not. Person names may be one or two words. Count, order, and list must match. No duplicates. Spaces are allowed. Return only JSON: {\"names\":[...]}. Write in English.",
  bond: "Write relations only, no coordinates. Relations follow this world; do not make everyone kin. Friends, foes, pets, cherished things, or other fitting bonds are fine, and they should not repeat. Each needs bond, a, b, form (person, pet, or thing), say (a public line; the other name as {other}), wronged (what this side says if the player wrongs the other), cares (true or false), mark (a short visible trait both can see, or empty; if kin, both share it, following this world's tone). Write 2 to 4 bonds. Return only JSON: {\"bonds\":[...]}. Write in English.",
} as const;

export type SkillId = keyof typeof SKILLS;

export function skillText(id: SkillId, lang: Lang): string {
  return lang === "en" ? SKILLS_EN[id] : SKILLS[id];
}

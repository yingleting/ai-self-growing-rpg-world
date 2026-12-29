import assert from "node:assert/strict";
import test from "node:test";
import { setLangForTest } from "./i18n.ts";
import { draftSay, liveBrief, questStatusLabel, type QuestRow } from "./quest.ts";

setLangForTest("zh");

function sample(partial: Partial<QuestRow>): QuestRow {
  return {
    id: "q",
    giver_id: "",
    template: "visit",
    target_ref: "",
    target_name: "河口镇",
    count_need: 1,
    count_have: 0,
    status: "offered",
    reward_gold: 8,
    reward_item: null,
    phrase: "去看看河口镇",
    say: "",
    brief: "",
    allow_betray: 0,
    ...partial,
  };
}

test("visit brief uses the place and progress, not the spoken line", () => {
  const brief = liveBrief(sample({}));
  assert.match(brief, /到河口镇找/);
  assert.match(brief, /未到/);
  assert.match(brief, /8钱/);
  assert.equal(questStatusLabel(sample({})), "未答应");
});

test("kill brief stays at one knockdown", () => {
  const brief = liveBrief(sample({ template: "kill", target_name: "枯草野", status: "active", count_have: 1 }));
  assert.match(brief, /在枯草野打倒挡路的/);
  assert.match(brief, /已打倒/);
  assert.equal(questStatusLabel(sample({ template: "kill", status: "active", count_have: 1 })), "可交差");
});

test("draft speech can call the player but the brief uses 你-facing instructions", () => {
  const say = draftSay({
    template: "boss",
    giver: "阿盐",
    place: "灯塔野",
    person: "",
    item: "",
    player: "阿潮",
    reward: "给你一件东西",
  });
  assert.match(say, /阿潮/);
  const brief = liveBrief(sample({ template: "boss", target_name: "灯塔野", reward_gold: 0 }));
  assert.match(brief, /到灯塔野打倒最难对付的/);
  assert.doesNotMatch(brief, /阿潮/);
});

test("rest brief asks to recover in place", () => {
  const brief = liveBrief(sample({ template: "rest", target_name: "河口村" }));
  assert.match(brief, /在河口村用能回血的地方/);
  assert.match(brief, /还没去补体力/);
});

test("cross brief only names the direction", () => {
  const brief = liveBrief(sample({ template: "cross", target_name: "北边", reward_gold: 8 }));
  assert.match(brief, /到当前世界的北边走出去/);
  assert.doesNotMatch(brief, /灯塔/);
});

test("english briefs follow the current language", () => {
  setLangForTest("en");
  const brief = liveBrief(sample({}));
  assert.match(brief, /Go to 河口镇 and find/);
  assert.match(brief, /Not yet arrived/);
  setLangForTest("zh");
});

import assert from "node:assert/strict";
import test from "node:test";
import { setLangForTest } from "../i18n.ts";
import { fillName, type NameContext } from "./name.ts";
import { toChineseName, toEnglishName } from "./translit.ts";

const world: NameContext = { pitch: "盐与灯塔的海边", tone: "潮气和旧灯", truths: ["路是连着的"], lang: "zh" };
const english: NameContext = { pitch: "盐与灯塔的海边", tone: "潮气和旧灯", truths: ["路是连着的"], lang: "en" };

test("offline names come from the pitch", () => {
  setLangForTest("zh");
  const used = new Set<string>();
  const town = fillName(world, { kind: "region", hint: "town" }, 0, used);
  used.add(town);
  const village = fillName(world, { kind: "region", hint: "village" }, 1, used);
  used.add(village);
  const person = fillName(world, { kind: "person", hint: "居民" }, 2, used);
  assert.match(town, /城$/);
  assert.match(village, /镇$/);
  assert.equal(/[城镇]$/.test(person), false);
  assert.equal(town.includes("盐") || town.includes("灯") || town.includes("塔") || town.includes("海"), true);
  setLangForTest(null);
});

test("english offline names do not use chinese town suffixes", () => {
  setLangForTest("en");
  const used = new Set<string>();
  const town = fillName(english, { kind: "region", hint: "town" }, 0, used);
  used.add(town);
  const village = fillName(english, { kind: "region", hint: "village" }, 1, used);
  assert.match(town, /Town$/);
  assert.match(village, /Village$/);
  assert.equal(/[城镇]$/.test(town), false);
  assert.equal(town.includes(" "), true);
  setLangForTest(null);
});

test("many places stay distinct", () => {
  setLangForTest("zh");
  const used = new Set<string>();
  const names: string[] = [];
  for (let index = 0; index < 12; index += 1) {
    const name = fillName(world, { kind: "region", hint: index % 2 ? "village" : "town" }, index, used);
    used.add(name);
    names.push(name);
  }
  assert.equal(new Set(names).size, names.length);
  setLangForTest(null);
});

test("names transliterate by sound", () => {
  assert.equal(toChineseName("Jim"), "吉姆");
  assert.equal(toEnglishName("赵林"), "zhao lin");
});

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { closeDatabase, initDatabase, run, get } from "./db.ts";
import { setLangForTest } from "./i18n.ts";
import { shown } from "./shown.ts";

test("a shown name is transliterated once and then reused", () => {
  const file = path.join(os.tmpdir(), `verge-shown-${process.pid}.sqlite`);
  fs.rmSync(file, { force: true });
  process.env.GAME_DB = file;
  assert.equal(initDatabase(), true);
  run(
    "INSERT INTO worlds (id, name, width, height, seed) VALUES ('w1', '赵林', 8, 8, '1')",
  );
  setLangForTest("en");
  assert.equal(shown("worlds", "w1"), "zhao lin");
  const first = get<{ name_en: string; name_zh: string }>("SELECT name_en, name_zh FROM worlds WHERE id = 'w1'");
  assert.equal(first?.name_en, "zhao lin");
  setLangForTest("zh");
  assert.equal(shown("worlds", "w1"), "赵林");
  setLangForTest("en");
  assert.equal(shown("worlds", "w1"), "zhao lin");
  const again = get<{ name_en: string }>("SELECT name_en FROM worlds WHERE id = 'w1'");
  assert.equal(again?.name_en, first?.name_en);
  run("INSERT INTO worlds (id, name, width, height, seed) VALUES ('w2', 'Jim', 8, 8, '2')");
  setLangForTest("zh");
  assert.equal(shown("worlds", "w2"), "吉姆");
  setLangForTest("en");
  assert.equal(shown("worlds", "w2"), "Jim");
  setLangForTest(null);
  closeDatabase();
  fs.rmSync(file, { force: true });
});

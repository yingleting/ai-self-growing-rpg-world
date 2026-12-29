// 页面只负责画。格子、对话、战斗和存档都由服务器算好再送来。
import { t, type Lang } from "./i18n.ts";

const TITLE = "ai-self-growing-rpg-world";

type Cell = { ch: string; kind: string; note: string };
type Action = { id: string; label: string; hint: string; rare?: boolean };
type Hint = { id: string; text: string };
type View = {
  screen: "title" | "play" | "error";
  lang: Lang;
  error: string;
  note: string;
  world: string;
  region: string;
  hp: number;
  maxHp: number;
  mp: number;
  maxMp: number;
  lean: string;
  gold: number;
  steps: number;
  saved: boolean;
  log: string[];
  map: Cell[][];
  atlas: Array<{ x: number; y: number; ch: string; name: string; sighting: string; here: boolean; seen: boolean; generated: boolean; quest: boolean; note: string }>;
  atlasRim: { n: boolean; s: boolean; e: boolean; w: boolean; notes: { N: string; S: string; E: string; W: string } };
  bag: Array<{ id: string; name: string; kind: string; qty: number; worn: boolean; slot: string; durability: number; affixName: string }>;
  worn: { hand: string; body: string; wear: string };
  canWear: boolean;
  quests: Array<{ id: string; line: string; status: string; brief: string; say: string; spine: boolean; hereWorld: boolean; done: boolean }>;
  goal: string;
  next: string;
  hint: Hint | null;
  arrive: string;
  glyphs: Array<[string, string]>;
  canAsk: boolean;
  talk: { name: string; shop: Array<{ id: string; name: string; price: number }>; memories: Array<{ id: string; text: string }> } | null;
  combat: { name: string; hp: number; max: number; mp: number; maxMp: number } | null;
  actions: Action[];
  settings: { lang: Lang; baseUrl: string; model: string; hasKey: boolean; saveFile: string };
  palette: Palette;
};

type Palette = { paper: string; ink: string; muted: string; quest: string; shop: string; foe: string };

const app = document.querySelector("#app");
let view: View | null = null;
let tab = "map";
let busy = false;
let pending: string | null = null;
let atlasLine = "";
let mapLine = "";
let note = "";
let helpSay = "";
let showDoneQuests = false;
let models: string[] = [];
let watching = 0;
let watchToken = 0;
let paving = "";
let keepPlay = false;

type Progress = {
  busy: boolean;
  lines: string[];
  current: string;
  atlas: Array<{ x: number; y: number; biome: string }>;
  palette: Palette | null;
  model: { yes: number; no: number; cache: number };
};

window.addEventListener("keydown", (event) => {
  const tag = (event.target as HTMLElement | null)?.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
  const dir: Record<string, string> = { w: "n", a: "w", s: "s", d: "e" };
  const next = dir[event.key.toLowerCase()];
  if (!next || view?.screen !== "play") return;
  event.preventDefault();
  void go(next);
});

async function go(dir: string): Promise<void> {
  if (busy) {
    pending = dir;
    return;
  }
  busy = true;
  try {
    if (needsFresh(dir)) watchGeneration(true);
    view = await post("/api/move", { dir });
    render();
  } catch (error) {
    note = error instanceof Error ? error.message : String(error);
    render();
  } finally {
    stopWatch();
    paving = "";
    keepPlay = false;
    busy = false;
    const next = pending;
    pending = null;
    if (next) void go(next);
  }
}

async function post(url: string, body: unknown): Promise<View> {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const next = (await response.json()) as Partial<View> & { error?: string };
  if (!response.ok || !next.screen || (next.screen !== "title" && next.screen !== "play" && next.screen !== "error")) {
    throw new Error(typeof next.error === "string" && next.error ? next.error : tt("error.request"));
  }
  const viewNext = next as View;
  if (typeof viewNext.note === "string") note = viewNext.note;
  return viewNext;
}

function needsFresh(dir: string): boolean {
  if (!view?.map.length) return false;
  const height = view.map.length;
  const width = view.map[0]?.length ?? 0;
  let px = -1;
  let py = -1;
  view.map.forEach((row, y) => {
    row.forEach((cell, x) => {
      if (cell.ch === "*") {
        px = x;
        py = y;
      }
    });
  });
  const step: Record<string, [number, number]> = { n: [0, -1], s: [0, 1], w: [-1, 0], e: [1, 0] };
  const delta = step[dir];
  if (!delta || px < 0) return false;
  const nx = px + delta[0];
  const ny = py + delta[1];
  if (ny >= 0 && nx >= 0 && ny < height && nx < width) return false;
  const here = view.atlas.find((cell) => cell.here);
  if (!here) return true;
  const next = view.atlas.find((cell) => cell.x === here.x + delta[0] && cell.y === here.y + delta[1]);
  if (!next) {
    paving = tt("gen.otherLand");
    return true;
  }
  paving = next.name || tt("gen.thisCell");
  return !next.generated;
}

function watchGeneration(keep = false): void {
  stopWatch();
  keepPlay = keep;
  const token = ++watchToken;
  const paint = (): void => {
    if (token !== watchToken) return;
    void fetch("/api/progress")
      .then((response) => response.json())
      .then((data: Progress) => {
        if (token !== watchToken) return;
        paintGeneration(data);
      })
      .catch(() => undefined);
  };
  paint();
  watching = window.setInterval(paint, 500);
}

function stopWatch(): void {
  watchToken += 1;
  if (!watching) return;
  window.clearInterval(watching);
  watching = 0;
}

function paintGeneration(progress: Progress): void {
  if (!app) return;
  const width = Math.max(0, ...progress.atlas.map((cell) => cell.x)) + 1;
  const height = Math.max(0, ...progress.atlas.map((cell) => cell.y)) + 1;
  const grid: string[] = [];
  if (progress.atlas.length) {
    for (let y = 0; y < height; y += 1) {
      let line = "";
      for (let x = 0; x < width; x += 1) {
        const cell = progress.atlas.find((item) => item.x === x && item.y === y);
        const ch = !cell ? " " : cell.biome === "town" ? "0" : cell.biome === "village" ? '"' : "~";
        line += `<span>${esc(ch)}</span>`;
      }
      grid.push(line);
    }
  }
  const lines = progress.lines.length ? progress.lines : [tt("gen.ready")];
  const model = progress.model ?? { yes: 0, no: 0, cache: 0 };
  const modelLine = tt("gen.model", { yes: model.yes, no: model.no, cache: model.cache });
  applyPalette(progress.palette);
  const pavingLine = paving ? (paving === tt("gen.otherLand") ? tt("gen.crossed") : tt("gen.paving", { name: paving })) : "";
  if (keepPlay && view?.screen === "play") {
    app.innerHTML = `<div id="column">
      <h1>${TITLE}</h1>
      <div id="status">${esc(view.world)} · ${esc(view.region)}</div>
      ${pavingLine ? `<p id="hint">${esc(pavingLine)}</p>` : ""}
      <div id="map">${pavingLine || tt("gen.pavingHere")}</div>
      <div id="log">${lines.map((line) => `<div>${esc(line)}</div>`).join("")}<div>${esc(modelLine)}</div></div>
    </div>`;
    stickLog();
    return;
  }
  app.innerHTML = `<div id="column"><h1>${TITLE}</h1>${grid.length ? `<div id="atlas">${grid.join("<br>")}</div>` : ""}<div id="log">${lines.map((line) => `<div>${esc(line)}</div>`).join("")}<div>${esc(modelLine)}</div></div></div>`;
  stickLog();
}

function stickLog(): void {
  const log = document.querySelector("#log");
  if (log) log.scrollTop = log.scrollHeight;
}

function applyPalette(palette: Partial<Palette> | null | undefined): void {
  const plain: Palette = { paper: "#ffffff", ink: "#000000", muted: "#666666", quest: "#8a5a00", shop: "#1b6b3a", foe: "#a32020" };
  const root = document.documentElement;
  (["paper", "ink", "muted", "quest", "shop", "foe"] as const).forEach((key) => {
    const value = palette?.[key] ?? "";
    root.style.setProperty(`--${key}`, /^#[0-9a-fA-F]{6}$/.test(value) ? value : plain[key]);
  });
}

async function load(): Promise<void> {
  const response = await fetch("/api/state");
  view = (await response.json()) as View;
  if (typeof view.note === "string") note = view.note;
  render();
}

function render(): void {
  if (!app || !view) return;
  document.documentElement.lang = view.lang === "zh" ? "zh" : "en";
  if (view.screen === "error") {
    applyPalette(null);
    app.innerHTML = `<div id="column"><h1>${TITLE}</h1><p>${esc(view.error || tt("error.save"))}</p></div>`;
    return;
  }
  if (view.screen === "title") {
    applyPalette(null);
    if (view.note) note = view.note;
    app.innerHTML = `<div id="column">
      <h1>${TITLE}</h1>
      <p>${esc(tt("title.lead"))}</p>
      <textarea id="pitch"></textarea>
      <div><button id="enter" type="button">${esc(tt("title.enter"))}</button></div>
      <p>${esc(tt("title.offline"))}</p>
      ${langSwitch()}
      ${settingsForm()}
      <p id="hint">${esc(note)}</p>
    </div>`;
    bindSettings();
    document.querySelector("#enter")?.addEventListener("click", () => {
      const pitch = (document.querySelector("#pitch") as HTMLTextAreaElement | null)?.value ?? "";
      watchGeneration(false);
      void post("/api/start", { pitch })
        .then((next) => {
          view = next;
          if (typeof next.note === "string") note = next.note;
          render();
        })
        .catch((error: unknown) => {
          note = error instanceof Error ? error.message : String(error);
          render();
        })
        .finally(() => stopWatch());
    });
    return;
  }
  const saved = view.saved ? tt("status.saved") : "";
  if (typeof view.note === "string") note = view.note;
  applyPalette(view.palette);
  const hint = view.hint
    ? `<div id="tip"><div>${esc(view.hint.text)}</div><button type="button" data-act="hint:${esc(view.hint.id)}">${esc(tt("hint.ok"))}</button></div>`
    : "";
  app.innerHTML = `<div id="column">
    <h1>${TITLE}</h1>
    <div id="status">${esc(tt("status.hp"))} ${meter(view.hp, view.maxHp)} ${view.hp}/${view.maxHp}${view.maxMp > 0 ? ` ${esc(tt("status.mp"))} ${meter(view.mp, view.maxMp)} ${view.mp}/${view.maxMp}` : ""} ${esc(tt("status.gold"))} ${view.gold} ${esc(tt("status.steps"))} ${view.steps}${saved}<br>${esc(view.world)} · ${esc(view.region)}${view.goal ? `<br>${esc(tt("status.goal"))}${esc(view.goal)}` : ""}${view.next ? `<br>${esc(tt("status.next"))}${esc(view.next)}` : ""}${view.combat ? `<br>${esc(view.combat.name)} ${esc(tt("status.hp"))} ${meter(view.combat.hp, view.combat.max)} ${view.combat.hp}/${view.combat.max}${view.combat.maxMp > 0 ? ` ${esc(tt("status.mp"))} ${meter(view.combat.mp, view.combat.maxMp)} ${view.combat.mp}/${view.combat.maxMp}` : ""}` : ""}</div>
    ${view.arrive ? `<p id="arrive">${esc(view.arrive)}</p>` : ""}
    ${note ? `<p id="hint">${esc(note)}</p>` : ""}
    ${hint}
    <div id="map">${drawMap(view.map)}</div>
    <div id="map-line">${esc(mapLine)}</div>
    <div id="log">${view.log.map((line) => `<div>${esc(line)}</div>`).join("") || "<div>……</div>"}</div>
    <div id="tabs">${(["map", "atlas", "bag", "quests", "help", "glyphs", "settings"] as const).map((name) => `<button type="button" class="${tab === name ? "on" : ""}" data-tab="${name}">${esc(tt(`tab.${name}`))}</button>`).join("")}</div>
    <div id="panel">${panel()}</div>
    <div id="actions">${view.actions.map((action) => `<button type="button" class="${action.rare ? "rare" : ""}" data-act="${esc(action.id)}" title="${esc(action.hint || "")}">${esc(action.label)}</button>`).join("")}</div>
    ${view.talk ? `<form id="say"><input id="line" autocomplete="off" placeholder="${esc(tt("talk.placeholder", { name: view.talk.name }))}"><button type="submit">${esc(tt("talk.send"))}</button></form>${memories(view.talk)}` : ""}
  </div>`;
  stickLog();
  document.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((button) => {
    button.addEventListener("click", () => {
      const name = button.dataset.tab ?? "map";
      tab = tab === "glyphs" && name === "glyphs" ? "map" : name;
      render();
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-act]").forEach((button) => {
    button.addEventListener("click", () => {
      void post("/api/act", { action: button.dataset.act }).then((next) => {
        view = next;
        render();
      });
    });
  });
  document.querySelector("#say")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = document.querySelector("#line") as HTMLInputElement | null;
    const text = input?.value ?? "";
    void post("/api/talk", { text }).then((next) => {
      view = next;
      render();
    });
  });
  bindPanel();
}

function meter(current: number, max: number): string {
  const width = max > 0 ? Math.max(0, Math.min(100, Math.round((current / max) * 100))) : 0;
  return `<span class="meter"><i style="width:${width}%"></i></span>`;
}

function drawMap(rows: Cell[][]): string {
  return rows
    .map((row, y) =>
      row
        .map(
          (cell, x) =>
            `<span class="${esc(cell.kind)}" title="${esc(cell.note)}" data-mx="${x}" data-my="${y}">${esc(cell.ch)}</span>`,
        )
        .join(""),
    )
    .join("<br>");
}

function memories(_talk: NonNullable<View["talk"]>): string {
  return "";
}

function glyphBlock(): string {
  if (!view) return "";
  return view.glyphs.map(([ch, name]) => `<div class="row">${esc(ch)}　${esc(name)}</div>`).join("");
}

function panel(): string {
  if (!view) return "";
  if (tab === "atlas") {
    const width = Math.max(0, ...view.atlas.map((cell) => cell.x)) + 1;
    const height = Math.max(0, ...view.atlas.map((cell) => cell.y)) + 1;
    const grid: string[] = [];
    for (let y = 0; y < height; y += 1) {
      let line = "";
      for (let x = 0; x < width; x += 1) {
        const cell = view.atlas.find((item) => item.x === x && item.y === y);
        if (!cell) {
          line += " ";
          continue;
        }
        const cls = [cell.here ? "here" : cell.seen ? "" : "unseen", cell.quest ? "quest" : ""].filter(Boolean).join(" ");
        line += `<span class="${cls}" data-x="${cell.x}" data-y="${cell.y}" title="${esc(cell.note)}">${esc(cell.ch)}</span>`;
      }
      grid.push(line);
    }
    const rim = view.atlasRim ?? { n: false, s: false, e: false, w: false, notes: { N: "", S: "", E: "", W: "" } };
    const bar = (side: "N" | "S" | "E" | "W", hot: boolean, ch: string) =>
      `<span class="rim${hot ? " quest" : ""}" data-rim="${side}" title="${esc(rim.notes[side])}">${ch}</span>`;
    const top = `${bar("N", rim.n, "─".repeat(Math.max(1, width + 2)))}`;
    const framed = grid.map((line) => `${bar("W", rim.w, "│")}${line}${bar("E", rim.e, "│")}`);
    const bottom = `${bar("S", rim.s, "─".repeat(Math.max(1, width + 2)))}`;
    return `<div id="atlas">${top}<br>${framed.join("<br>")}<br>${bottom}</div><div id="atlas-line">${esc(atlasLine || tt("atlas.hint"))}</div>`;
  }
  if (tab === "bag") {
    if (!view) return "";
    const page = view;
    const worn = `<div class="row">${esc(tt("bag.hand"))}${esc(page.worn.hand || tt("bag.emptySlot"))} ${esc(tt("bag.body"))}${esc(page.worn.body || tt("bag.emptySlot"))} ${esc(tt("bag.wear"))}${esc(page.worn.wear || tt("bag.emptySlot"))}</div>`;
    const rows = page.bag.map((item) => {
      const sell = item.kind === "key" || item.kind === "thing" || item.kind === "token" ? "" : ` <button type="button" data-sell="${esc(item.id)}">${esc(tt("bag.sell"))}</button>`;
      const wear = page.canWear && item.slot
        ? item.worn
          ? ` <button type="button" data-unwear="${esc(item.slot)}">${esc(tt("bag.unwear"))}</button>`
          : ` <button type="button" data-wear="${esc(item.id)}">${esc(tt("bag.wearOn"))}</button>`
        : "";
      const affix = item.affixName ? ` (${item.affixName})` : "";
      const left = item.durability > 0 ? tt("bag.durability", { n: item.durability }) : "";
      return `<div class="row">${esc(item.name)}${esc(affix)} × ${item.qty}${left}${item.worn ? esc(tt("bag.worn")) : ""}${wear}${sell}</div>`;
    });
    return worn + (rows.join("") || `<div>${esc(tt("bag.empty"))}</div>`);
  }
  if (tab === "quests") {
    const open = view.quests.filter((quest) => showDoneQuests || !quest.done);
    const rank = (quest: View["quests"][number]) => {
      if (quest.done) return 3;
      if (quest.spine && quest.hereWorld) return 0;
      if (quest.hereWorld) return 1;
      return 2;
    };
    const rows = [...open].sort((a, b) => rank(a) - rank(b)).map((quest) => questBlock(quest)).join("");
    const toggle = `<button type="button" id="quest-done">${esc(showDoneQuests ? tt("quest.hideDone") : tt("quest.showDone"))}</button>`;
    return `<div class="row">${esc(tt("status.goal"))}${esc(view.goal)}</div>${toggle}${rows || `<div>${esc(tt("quest.none"))}</div>`}`;
  }
  if (tab === "help") {
    const ask = view.canAsk
      ? `<form id="ask"><input id="ask-line" autocomplete="off" placeholder="${esc(tt("help.askPh"))}"><button type="submit">${esc(tt("help.ask"))}</button></form>${helpSay ? `<div class="row">${esc(helpSay)}</div>` : ""}`
      : `<div class="row">${esc(tt("help.offline"))}</div>`;
    return `<div class="row">${esc(tt("help.walk"))}</div>
      <div class="row">${esc(tt("help.quests"))}</div>
      <div class="row">${esc(tt("help.world"))}</div>
      <div class="row">${esc(tt("help.fight"))}</div>
      <div class="row">${esc(tt("help.save"))}</div>
      <button type="button" id="hints-again">${esc(tt("help.again"))}</button>
      ${ask}
      <div class="row">${esc(tt("help.glyphs"))}</div>
      ${glyphBlock()}`;
  }
  if (tab === "glyphs") {
    return glyphBlock() + `<div class="row">${esc(tt("legend.walk"))}</div>`;
  }
  if (tab === "settings") {
    return `${langSwitch()}
      ${settingsForm()}
      <div class="row"><textarea id="again" placeholder="${esc(tt("set.againPh"))}"></textarea></div>
      <button type="button" id="again-go">${esc(tt("set.again"))}</button>
      <button type="button" id="export-save">${esc(tt("set.export"))}</button>
      <div class="row">${esc(tt("set.file"))}${esc(view.settings.saveFile)}</div>
      <div class="row">${esc(tt("set.delete"))}</div>
      <div class="row">${esc(tt("set.exportHelp"))}</div>
      <div class="row">${esc(tt("set.import"))}</div>
      <p id="hint">${esc(note)}</p>`;
  }
  return `<div>${esc(tt("map.walk"))}</div>`;
}

function questBlock(quest: View["quests"][number]): string {
  const main = quest.spine && quest.hereWorld && !quest.done ? " main" : "";
  const tag = quest.spine && quest.hereWorld ? tt("quest.main") : "";
  return `<div class="quest-card${main}"><div class="say">${esc(tag)}${esc(quest.status)} ${esc(tt("quest.said"))}${esc(quest.say)}</div><div>${esc(quest.brief)}</div></div>`;
}

function settingsForm(): string {
  if (!view) return "";
  const options = models.map((model) => `<option ${model === view?.settings.model ? "selected" : ""}>${esc(model)}</option>`).join("");
  return `<div class="row">${esc(tt("set.url"))} <input id="base" value="${esc(view.settings.baseUrl)}"></div>
    <div class="row">${esc(tt("set.key"))} <input id="key" type="password" placeholder="${esc(view.settings.hasKey ? tt("set.keySaved") : tt("set.keyNone"))}"></div>
    <div class="row">${esc(tt("set.model"))} <select id="models"><option value="">${esc(tt("set.hand"))}</option>${options}</select> <input id="model" value="${esc(view.settings.model)}"></div>
    <button type="button" id="save-set">${esc(tt("set.save"))}</button>
    <button type="button" id="load-models">${esc(tt("set.load"))}</button>
    <button type="button" id="try-model">${esc(tt("set.test"))}</button>
    <button type="button" id="clear-key">${esc(tt("set.clear"))}</button>`;
}

function langSwitch(): string {
  const current = view?.lang ?? "en";
  return `<div class="row">${esc(tt("set.lang"))}
    <button type="button" data-lang="en" class="${current === "en" ? "on" : ""}">${esc(tt("set.en"))}</button>
    <button type="button" data-lang="zh" class="${current === "zh" ? "on" : ""}">${esc(tt("set.zh"))}</button>
  </div>`;
}

function tt(key: string, vars?: Record<string, string | number>): string {
  return t(view?.lang ?? "en", key, vars);
}

function bindSettings(): void {
  document.querySelectorAll<HTMLButtonElement>("[data-lang]").forEach((button) => {
    button.addEventListener("click", () => {
      const lang = button.dataset.lang === "zh" ? "zh" : "en";
      void post("/api/settings", { lang }).then((next) => {
        view = next;
        document.documentElement.lang = next.lang;
        render();
      });
    });
  });
  document.querySelector("#save-set")?.addEventListener("click", () => void saveSettings(false));
  document.querySelector("#clear-key")?.addEventListener("click", () => void saveSettings(true));
  document.querySelector("#load-models")?.addEventListener("click", async () => {
    const response = await fetch("/api/models");
    const data = (await response.json()) as { models?: string[]; error?: string };
    models = data.models ?? [];
    note = data.error || (models.length ? tt("set.models", { n: models.length }) : tt("set.noModels"));
    render();
  });
  document.querySelector("#try-model")?.addEventListener("click", async () => {
    const response = await fetch("/api/llm/test", { method: "POST" });
    const data = (await response.json()) as { ok?: boolean; text?: string; error?: string };
    note = data.ok ? tt("set.tried", { text: data.text ?? "" }) : data.error || tt("set.offline");
    render();
  });
  document.querySelector("#models")?.addEventListener("change", (event) => {
    const value = (event.target as HTMLSelectElement).value;
    const input = document.querySelector("#model") as HTMLInputElement | null;
    if (input && value) input.value = value;
  });
}

function bindPanel(): void {
  document.querySelectorAll<HTMLElement>("#map span").forEach((cell) => {
    const show = () => {
      const x = Number(cell.dataset.mx);
      const y = Number(cell.dataset.my);
      const found = view?.map[y]?.[x];
      mapLine = found?.note ?? "";
      const line = document.querySelector("#map-line");
      if (line) line.textContent = mapLine;
    };
    cell.addEventListener("click", show);
    cell.addEventListener("mouseenter", show);
  });
  document.querySelectorAll<HTMLElement>("#atlas span").forEach((cell) => {
    const show = () => {
      const rim = cell.dataset.rim as "N" | "S" | "E" | "W" | undefined;
      if (rim) {
        atlasLine = view?.atlasRim?.notes[rim] || tt("atlas.rim");
      } else {
        const x = Number(cell.dataset.x);
        const y = Number(cell.dataset.y);
        const found = view?.atlas.find((item) => item.x === x && item.y === y);
        atlasLine = found?.note || (found ? `${found.name} ${found.here && !found.sighting ? tt("atlas.here") : found.sighting || tt("atlas.unseen")}` : "");
      }
      const line = document.querySelector("#atlas-line");
      if (line) line.textContent = atlasLine;
    };
    cell.addEventListener("click", show);
    cell.addEventListener("mouseenter", show);
  });
  document.querySelectorAll<HTMLButtonElement>("[data-wear]").forEach((button) => {
    button.addEventListener("click", () => {
      void post("/api/act", { action: `wear:${button.dataset.wear}` }).then((next) => {
        view = next;
        render();
      });
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-unwear]").forEach((button) => {
    button.addEventListener("click", () => {
      void post("/api/act", { action: `unwear:${button.dataset.unwear}` }).then((next) => {
        view = next;
        render();
      });
    });
  });
  document.querySelectorAll<HTMLButtonElement>("[data-sell]").forEach((button) => {
    button.addEventListener("click", () => {
      void post("/api/act", { action: `sell:${button.dataset.sell}` }).then((next) => {
        view = next;
        render();
      });
    });
  });
  document.querySelector("#quest-done")?.addEventListener("click", () => {
    showDoneQuests = !showDoneQuests;
    render();
  });
  document.querySelector("#hints-again")?.addEventListener("click", () => {
    void post("/api/act", { action: "hints:reset" }).then((next) => {
      view = next;
      render();
    });
  });
  document.querySelector("#ask")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = document.querySelector("#ask-line") as HTMLInputElement | null;
    const question = input?.value ?? "";
    void fetch("/api/help", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ question }),
    })
      .then((response) => response.json())
      .then((data: { say?: string }) => {
        helpSay = data.say || "";
        render();
      });
  });
  bindSettings();
  document.querySelector("#export-save")?.addEventListener("click", () => void downloadSave());
  document.querySelector("#again-go")?.addEventListener("click", () => {
    const pitch = (document.querySelector("#again") as HTMLTextAreaElement | null)?.value ?? "";
    watchGeneration(false);
    void post("/api/start", { pitch })
      .then((next) => {
        view = next;
        if (typeof next.note === "string") note = next.note;
        render();
      })
      .catch((error: unknown) => {
        note = error instanceof Error ? error.message : String(error);
        render();
      })
      .finally(() => stopWatch());
  });
}

async function downloadSave(): Promise<void> {
  const response = await fetch("/api/export");
  const body = await response.text();
  const file = new Blob([body], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(file);
  link.download = "verge.json";
  link.click();
  URL.revokeObjectURL(link.href);
}

async function saveSettings(clearKey: boolean): Promise<void> {
  view = await post("/api/settings", {
    lang: view?.lang ?? "en",
    baseUrl: (document.querySelector("#base") as HTMLInputElement | null)?.value ?? "",
    apiKey: (document.querySelector("#key") as HTMLInputElement | null)?.value ?? "",
    model: (document.querySelector("#model") as HTMLInputElement | null)?.value ?? "",
    clearKey,
  });
  note = clearKey ? tt("set.cleared") : tt("set.saved");
  render();
}

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);
}

void load();

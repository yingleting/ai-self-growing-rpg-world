import fs from "node:fs";
import path from "node:path";

export type AppConfig = {
  lang: "en" | "zh";
  llm: {
    baseUrl: string;
    apiKey: string;
    model: string;
  };
};

const configPath = path.join(process.cwd(), "config.json");
const examplePath = path.join(process.cwd(), "config.example.json");

export function readConfig(): AppConfig {
  if (!fs.existsSync(configPath)) fs.copyFileSync(examplePath, configPath);
  const raw = JSON.parse(fs.readFileSync(configPath, "utf8")) as Partial<AppConfig> & { llm?: Partial<AppConfig["llm"]> };
  return {
    lang: raw.lang === "zh" ? "zh" : "en",
    llm: {
      baseUrl: (raw.llm?.baseUrl || "https://api.openai.com/v1").replace(/\/$/, ""),
      apiKey: raw.llm?.apiKey || "",
      model: raw.llm?.model || "",
    },
  };
}

export function writeConfig(next: AppConfig): void {
  fs.writeFileSync(configPath, JSON.stringify(next, null, 2));
}

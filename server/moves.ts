import { t } from "./i18n.ts";

// 招式只许这三种效果。名字另走起名工具，伤害数字不让模型改。
export const EFFECTS = ["heavy", "guard", "sure"] as const;
export type Effect = (typeof EFFECTS)[number];

export const CHARGE_GAIN = 40;

export function isEffect(value: string): value is Effect {
  return value === "heavy" || value === "guard" || value === "sure";
}

export function effectCost(effect: Effect): number {
  return effect === "sure" ? 70 : 50;
}

export function effectHint(effect: Effect | "charge"): string {
  if (effect === "heavy") return t("effect.heavy");
  if (effect === "guard") return t("effect.guard");
  if (effect === "sure") return t("effect.sure");
  return t("effect.charge");
}

export function offlineEffects(seed: number, count: number): Effect[] {
  const picked: Effect[] = [];
  for (let step = 0; step < EFFECTS.length && picked.length < count; step += 1) {
    const effect = EFFECTS[(seed + step) % EFFECTS.length];
    if (effect && !picked.includes(effect)) picked.push(effect);
  }
  return picked;
}

export const NORMAL_KINDS = [
  { hp: 48, dmg: 14, goldMin: 8, goldMax: 16 },
  { hp: 64, dmg: 16, goldMin: 12, goldMax: 20 },
  { hp: 72, dmg: 18, goldMin: 16, goldMax: 24 },
];

export const STARTER_NORMAL = [
  { hp: 28, dmg: 6, goldMin: 2, goldMax: 4 },
  { hp: 32, dmg: 7, goldMin: 3, goldMax: 5 },
  { hp: 36, dmg: 8, goldMin: 4, goldMax: 6 },
];

export const LARGE_KIND = { hp: 120, dmg: 18, goldMin: 20, goldMax: 36 };
export const BOSS_STATS = { hp: 220, dmg: 24, goldMin: 40, goldMax: 80 };

export function hitChance(effect: "attack" | Effect): number {
  if (effect === "heavy") return 0.5;
  if (effect === "sure") return 0.95;
  return 0.8;
}

export function damageFactor(effect: "attack" | Effect): number {
  if (effect === "heavy") return 1.6;
  if (effect === "sure") return 1.2;
  return 1;
}

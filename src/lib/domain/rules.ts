/**
 * Business-rule accessors. Every limit, rate, toggle and policy value is a configuration record
 * (Config.rules) — code reads it by key and fails loudly when a rule is missing, never falling back to a literal.
 */
import type { BusinessRule, Config, RoundingMode } from "./types";

export class MissingRuleError extends Error {
  constructor(key: string) {
    super(`Business rule "${key}" is not configured.`);
    this.name = "MissingRuleError";
  }
}

export function findRule(config: Config, key: string): BusinessRule {
  const rule = config.rules?.find((r) => r.key === key);
  if (!rule) throw new MissingRuleError(key);
  return rule;
}

export function ruleNumber(config: Config, key: string): number {
  const v = findRule(config, key).value;
  if (typeof v !== "number") throw new MissingRuleError(key);
  return v;
}

/** Number rule that may be unset (null) — e.g. an optional cap. */
export function ruleNumberOrNull(config: Config, key: string): number | null {
  const v = findRule(config, key).value;
  return typeof v === "number" ? v : null;
}

export function ruleBool(config: Config, key: string): boolean {
  return findRule(config, key).value === true;
}

export function ruleText(config: Config, key: string): string {
  const v = findRule(config, key).value;
  if (typeof v !== "string") throw new MissingRuleError(key);
  return v;
}

export function ruleList(config: Config, key: string): string[] {
  const v = findRule(config, key).value;
  return Array.isArray(v) ? v : [];
}

/** Duration rules are stored as { amount, unit } and returned in minutes. */
export function ruleMinutes(config: Config, key: string): number {
  const v = findRule(config, key).value;
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new MissingRuleError(key);
  const factor: Record<string, number> = { minutes: 1, hours: 60, days: 1440 };
  return v.amount * (factor[v.unit] ?? 1);
}

export function ruleRounding(config: Config, key: string): RoundingMode {
  return ruleText(config, key) as RoundingMode;
}

/** Rounds a minor-unit amount to a configured increment (e.g. 100 = whole naira) with the given mode. */
export function roundToIncrement(value: number, increment: number, mode: RoundingMode): number {
  if (increment <= 1) {
    return applyMode(value, mode);
  }
  return applyMode(value / increment, mode) * increment;
}

function applyMode(v: number, mode: RoundingMode): number {
  const x = Number(v.toFixed(6));
  const floor = Math.floor(x);
  const frac = Number((x - floor).toFixed(6));
  switch (mode) {
    case "DOWN":
      return floor;
    case "UP":
      return frac > 0 ? floor + 1 : floor;
    case "HALF_EVEN":
      return frac > 0.5 ? floor + 1 : frac < 0.5 ? floor : floor % 2 === 0 ? floor : floor + 1;
    default:
      return frac >= 0.5 ? floor + 1 : floor;
  }
}

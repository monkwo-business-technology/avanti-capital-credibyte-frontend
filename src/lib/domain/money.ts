import type { Minor, RoundingMode } from "./types";

/** Rounds a (possibly fractional) minor-unit amount to an integer using the configured rounding mode. */
export function roundMinor(value: number, mode: RoundingMode): Minor {
  // Strip binary noise (e.g. 2.4999999999 from 0.1 + 0.2 style artefacts) before rounding.
  const v = Number(value.toFixed(6));
  const sign = v < 0 ? -1 : 1;
  const abs = Math.abs(v);
  const floor = Math.floor(abs);
  const frac = Number((abs - floor).toFixed(6));
  let out: number;
  switch (mode) {
    case "DOWN":
      out = floor;
      break;
    case "UP":
      out = frac > 0 ? floor + 1 : floor;
      break;
    case "HALF_EVEN":
      out = frac > 0.5 ? floor + 1 : frac < 0.5 ? floor : floor % 2 === 0 ? floor : floor + 1;
      break;
    case "HALF_UP":
    default:
      out = frac >= 0.5 ? floor + 1 : floor;
  }
  return sign * out;
}

/** Major units (as entered by a user) → minor units. */
export function toMinor(major: number, minorUnits: number): Minor {
  return Math.round(major * 10 ** minorUnits);
}

/** Minor units → major units (for inputs and display). */
export function toMajor(minor: Minor, minorUnits: number): number {
  return minor / 10 ** minorUnits;
}

/** Percentage of an amount in minor units, rounded. `percent` is in percent units (2 = 2%). */
export function percentOf(amount: Minor, percent: number, mode: RoundingMode): Minor {
  return roundMinor((amount * percent) / 100, mode);
}

/** Splits `total` into `parts` integer amounts; the final part absorbs the rounding residual. */
export function splitEven(total: Minor, parts: number, mode: RoundingMode): Minor[] {
  if (parts <= 0) return [];
  const each = roundMinor(total / parts, mode);
  const out = Array.from({ length: parts }, () => each);
  out[parts - 1] = total - each * (parts - 1);
  return out;
}

export const sum = (values: Minor[]): Minor => values.reduce((a, b) => a + b, 0);

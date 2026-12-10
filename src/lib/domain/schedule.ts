import { addDays, periodDate } from "./dates";
import { percentOf, roundMinor, splitEven } from "./money";
import type { Config, InstallmentPlan, IsoDate, LookupItem, Minor, ProductTerms } from "./types";

export type FrequencyMeta = { periodsPerYear: number; monthsPerPeriod?: number; daysPerPeriod?: number };

/** Reads the configured repayment frequency attributes. */
export function frequencyMeta(config: Config, code: string): FrequencyMeta {
  const item: LookupItem | undefined = config.lookups.repaymentFrequencies.find((f) => f.code === code);
  if (!item?.meta?.periodsPerYear) throw new Error(`Repayment frequency "${code}" is not configured with periodsPerYear.`);
  return {
    periodsPerYear: Number(item.meta.periodsPerYear),
    monthsPerPeriod: item.meta.monthsPerPeriod ? Number(item.meta.monthsPerPeriod) : undefined,
    daysPerPeriod: item.meta.daysPerPeriod ? Number(item.meta.daysPerPeriod) : undefined,
  };
}

/** Interest calculation algorithm attached to a configured interest method (lookup meta.algorithm). */
export function interestAlgorithm(config: Config, code: string): "REDUCING_BALANCE" | "FLAT" {
  const item = config.lookups.interestMethods.find((m) => m.code === code);
  const algorithm = String(item?.meta?.algorithm ?? "");
  if (algorithm !== "REDUCING_BALANCE" && algorithm !== "FLAT") throw new Error(`Interest method "${code}" has no supported algorithm.`);
  return algorithm;
}

export type ScheduleInput = {
  principal: Minor;
  /** In `terms.tenureUnit` when set, otherwise a number of installments. */
  tenure: number;
  startDate: IsoDate;
  terms: Pick<ProductTerms, "frequency" | "interestMethod" | "annualRate" | "fees" | "firstRepaymentGraceDays" | "tenureUnit">;
  annualRateOverride?: number;
  /** Restructures re-amortise from their own start date: the first-repayment grace applies to origination only. */
  skipFirstRepaymentGrace?: boolean;
};

/** Number of installments for a tenure expressed in the product's tenure unit (tenorUnits lookup meta.months). */
export function installmentCount(config: Config, terms: Pick<ProductTerms, "frequency" | "tenureUnit">, tenure: number): number {
  if (!terms.tenureUnit) return tenure;
  const unit = config.lookups.tenorUnits.find((u) => u.code === terms.tenureUnit);
  const months = Number(unit?.meta?.months);
  if (!unit || !(months > 0)) throw new Error(`Tenure unit "${terms.tenureUnit}" is not configured with months.`);
  return Math.max(1, Math.round((tenure * months * frequencyMeta(config, terms.frequency).periodsPerYear) / 12));
}

/** Upfront fee total deducted at disbursement. */
export function upfrontFees(config: Config, principal: Minor, fees: ProductTerms["fees"]): Minor {
  const mode = config.settings.roundingMode;
  return fees.filter((f) => f.timing === "UPFRONT").reduce((acc, f) => acc + (f.type === "FLAT" ? f.value : percentOf(principal, f.value, mode)), 0);
}

/** Amortised fee total spread over installments. */
export function amortizedFees(config: Config, principal: Minor, fees: ProductTerms["fees"]): Minor {
  const mode = config.settings.roundingMode;
  return fees.filter((f) => f.timing === "AMORTIZED").reduce((acc, f) => acc + (f.type === "FLAT" ? f.value : percentOf(principal, f.value, mode)), 0);
}

/**
 * Builds a deterministic repayment schedule. The sum of scheduled principal always equals `principal`
 * (the final installment absorbs rounding residuals — PRD §3.2).
 */
export function buildSchedule(config: Config, input: ScheduleInput): InstallmentPlan[] {
  const mode = config.settings.roundingMode;
  const freq = frequencyMeta(config, input.terms.frequency);
  const algorithm = interestAlgorithm(config, input.terms.interestMethod);
  const rate = (input.annualRateOverride ?? input.terms.annualRate) / 100 / freq.periodsPerYear;
  const n = installmentCount(config, input.terms, input.tenure);
  const start = input.skipFirstRepaymentGrace ? input.startDate : addDays(input.startDate, input.terms.firstRepaymentGraceDays ?? 0);
  const P = input.principal;
  const feeParts = splitEven(amortizedFees(config, P, input.terms.fees), n, mode);
  const out: InstallmentPlan[] = [];

  if (algorithm === "FLAT") {
    const totalInterest = roundMinor(P * rate * n, mode);
    const interestParts = splitEven(totalInterest, n, mode);
    const principalParts = splitEven(P, n, mode);
    let balance = P;
    for (let k = 1; k <= n; k++) {
      const principal = principalParts[k - 1];
      out.push(plan(k, periodDate(start, k, freq), balance, principal, interestParts[k - 1], feeParts[k - 1]));
      balance -= principal;
    }
    return out;
  }

  // Reducing balance, equal total installments (annuity).
  const payment = rate === 0 ? P / n : (P * rate) / (1 - (1 + rate) ** -n);
  const level = roundMinor(payment, mode);
  let balance = P;
  for (let k = 1; k <= n; k++) {
    const interest = roundMinor(balance * rate, mode);
    const principal = k === n ? balance : Math.min(balance, level - interest);
    out.push(plan(k, periodDate(start, k, freq), balance, principal, interest, feeParts[k - 1]));
    balance -= principal;
  }
  return out;
}

function plan(no: number, dueDate: IsoDate, opening: Minor, principal: Minor, interest: Minor, fee: Minor): InstallmentPlan {
  return { no, dueDate, openingBalance: opening, principal, interest, fee, closingBalance: opening - principal, penalty: 0, penaltyWaived: 0 };
}

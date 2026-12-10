import { daysBetween } from "./dates";
import { roundMinor } from "./money";
import type {
  Allocation,
  InstallmentPlan,
  InstallmentStatus,
  IsoDate,
  Minor,
  Repayment,
  RoundingMode,
  Schedule,
  WaterfallComponent,
} from "./types";

export type InstallmentState = InstallmentPlan & {
  principalPaid: Minor;
  interestPaid: Minor;
  feePaid: Minor;
  penaltyPaid: Minor;
  /** Interest / fees not charged because the loan was settled early. */
  interestWaived: Minor;
  feeWaived: Minor;
  totalDue: Minor;
  totalPaid: Minor;
  outstanding: Minor;
  status: InstallmentStatus;
  dpd: number;
};

export type LoanPosition = {
  installments: InstallmentState[];
  allocations: Record<string, Allocation>;
  principalOutstanding: Minor;
  interestOutstanding: Minor;
  feeOutstanding: Minor;
  penaltyOutstanding: Minor;
  /** Principal outstanding plus interest, fees and penalties already due (the borrower's current balance). */
  loanBalance: Minor;
  overdueAmount: Minor;
  /** Outstanding on installments whose due date has passed, including those still inside the grace period. */
  arrearsAmount: Minor;
  maxDpd: number;
  advanceCredit: Minor;
  totalPaid: Minor;
  nextDue?: InstallmentState;
  settled: boolean;
};

export type LedgerOptions = {
  waterfall: WaterfallComponent[];
  gracePeriodDays: number;
  asOf: IsoDate;
  roundingMode: RoundingMode;
};

const emptyAllocation = (): Allocation => ({ penalty: 0, fee: 0, interest: 0, principal: 0, advance: 0 });

function initial(plan: InstallmentPlan): InstallmentState {
  return {
    ...plan,
    principalPaid: 0,
    interestPaid: 0,
    feePaid: 0,
    penaltyPaid: 0,
    interestWaived: 0,
    feeWaived: 0,
    totalDue: 0,
    totalPaid: 0,
    outstanding: 0,
    status: "PENDING",
    dpd: 0,
  };
}

/** Outstanding amount of one component, honouring penalty assessment dates (a penalty can't be paid before it exists). */
function componentOutstanding(i: InstallmentState, c: WaterfallComponent, on: IsoDate): Minor {
  switch (c) {
    case "PENALTY":
      if (!i.penaltyAssessedOn || i.penaltyAssessedOn > on) return 0;
      return Math.max(0, i.penalty - i.penaltyWaived - i.penaltyPaid);
    case "FEE":
      return Math.max(0, i.fee - i.feeWaived - i.feePaid);
    case "INTEREST":
      return Math.max(0, i.interest - i.interestWaived - i.interestPaid);
    case "PRINCIPAL":
      return Math.max(0, i.principal - i.principalPaid);
  }
}

function pay(i: InstallmentState, c: WaterfallComponent, amount: Minor, alloc: Allocation) {
  switch (c) {
    case "PENALTY":
      i.penaltyPaid += amount;
      alloc.penalty += amount;
      break;
    case "FEE":
      i.feePaid += amount;
      alloc.fee += amount;
      break;
    case "INTEREST":
      i.interestPaid += amount;
      alloc.interest += amount;
      break;
    case "PRINCIPAL":
      i.principalPaid += amount;
      alloc.principal += amount;
      break;
  }
}

function installmentOutstanding(i: InstallmentState, on: IsoDate): Minor {
  return (["PENALTY", "FEE", "INTEREST", "PRINCIPAL"] as const).reduce((a, c) => a + componentOutstanding(i, c, on), 0);
}

/** Interest accrued (pro-rata by days) on the current, not-yet-due installment as of `on`. */
function accruedCurrentInterest(items: InstallmentState[], startDate: IsoDate, on: IsoDate, mode: RoundingMode): { index: number; accrued: Minor } | null {
  const index = items.findIndex((i) => i.dueDate > on);
  if (index < 0) return null;
  const current = items[index];
  const prevDue = index === 0 ? startDate : items[index - 1].dueDate;
  const periodDays = Math.max(1, daysBetween(prevDue, current.dueDate));
  const elapsed = Math.min(periodDays, Math.max(0, daysBetween(prevDue, on)));
  const accrued = roundMinor((current.interest * elapsed) / periodDays, mode);
  return { index, accrued: Math.max(0, accrued - current.interestPaid) };
}

export type PayoffQuote = {
  asOf: IsoDate;
  principal: Minor;
  interest: Minor;
  fees: Minor;
  penalties: Minor;
  total: Minor;
};

/** Early payoff / settlement amount: outstanding principal + due & accrued interest + due fees and penalties (PRD 6.2.2). */
export function payoffQuote(schedule: Schedule, items: InstallmentState[], on: IsoDate, mode: RoundingMode): PayoffQuote {
  let principal = 0;
  let interest = 0;
  let fees = 0;
  let penalties = 0;
  for (const i of items) {
    principal += componentOutstanding(i, "PRINCIPAL", on);
    penalties += componentOutstanding(i, "PENALTY", on);
    if (i.dueDate <= on) {
      interest += componentOutstanding(i, "INTEREST", on);
      fees += componentOutstanding(i, "FEE", on);
    }
  }
  const accrued = accruedCurrentInterest(items, schedule.startDate, on, mode);
  if (accrued) interest += accrued.accrued;
  return { asOf: on, principal, interest, fees, penalties, total: principal + interest + fees + penalties };
}

/**
 * Replays posted repayments (in date order) against a schedule and returns installment balances,
 * per-repayment allocations and loan totals. Reversed repayments are skipped, so reversing a payment
 * deterministically restores the prior balances without deleting the payment record (PRD 6.2.1).
 */
export function computePosition(schedule: Schedule, repayments: Repayment[], options: LedgerOptions): LoanPosition {
  const items = schedule.installments.map(initial);
  const allocations: Record<string, Allocation> = {};
  let advanceCredit = 0;
  let settled = false;

  const posted = repayments
    .filter((r) => r.status === "POSTED" && r.scheduleVersion === schedule.version)
    .sort((a, b) => (a.date === b.date ? a.postedAt.localeCompare(b.postedAt) : a.date.localeCompare(b.date)));

  for (const r of posted) {
    const alloc = emptyAllocation();
    let left = r.amount;

    if (r.kind === "PAYOFF") {
      const accrued = accruedCurrentInterest(items, schedule.startDate, r.date, options.roundingMode);
      // Settle everything due, the accrued interest of the current period and all principal; waive the rest.
      for (const [idx, i] of items.entries()) {
        const due = i.dueDate <= r.date;
        for (const c of options.waterfall) {
          if (!due && (c === "INTEREST" || c === "FEE")) continue;
          const take = Math.min(left, componentOutstanding(i, c, r.date));
          if (take > 0) pay(i, c, take, alloc);
          left -= take;
        }
        if (!due) {
          if (accrued && idx === accrued.index) {
            const take = Math.min(left, accrued.accrued);
            pay(i, "INTEREST", take, alloc);
            left -= take;
          }
          i.interestWaived = Math.max(0, i.interest - i.interestPaid);
          i.feeWaived = Math.max(0, i.fee - i.feePaid);
        }
      }
      settled = items.every((i) => installmentOutstanding(i, r.date) === 0);
      alloc.advance = left;
      advanceCredit += left;
      allocations[r.id] = alloc;
      continue;
    }

    // 1) Installments already due, plus the current period's installment, in order and by waterfall component.
    const firstOpen = items.findIndex((i) => installmentOutstanding(i, r.date) > 0);
    for (const [idx, i] of items.entries()) {
      if (left <= 0) break;
      if (!(i.dueDate <= r.date || idx === firstOpen)) continue;
      for (const c of options.waterfall) {
        const take = Math.min(left, componentOutstanding(i, c, r.date));
        if (take > 0) pay(i, c, take, alloc);
        left -= take;
      }
    }
    // 2) Advance principal on future installments, earliest first.
    for (const i of items) {
      if (left <= 0) break;
      if (i.dueDate <= r.date) continue;
      const take = Math.min(left, componentOutstanding(i, "PRINCIPAL", r.date));
      if (take > 0) pay(i, "PRINCIPAL", take, alloc);
      left -= take;
    }
    // 3) Anything left is held as an advance credit.
    alloc.advance = left;
    advanceCredit += left;
    allocations[r.id] = alloc;
  }

  const asOf = options.asOf;
  for (const i of items) {
    i.totalDue = i.principal + i.interest - i.interestWaived + i.fee - i.feeWaived + (i.penaltyAssessedOn && i.penaltyAssessedOn <= asOf ? i.penalty - i.penaltyWaived : 0);
    i.totalPaid = i.principalPaid + i.interestPaid + i.feePaid + i.penaltyPaid;
    i.outstanding = installmentOutstanding(i, asOf);
    const daysLate = daysBetween(i.dueDate, asOf);
    const late = i.outstanding > 0 && daysLate > options.gracePeriodDays;
    if (i.outstanding === 0) i.status = "PAID";
    else if (i.totalPaid > 0) i.status = "PARTIALLY_PAID";
    else if (late) i.status = "OVERDUE";
    else i.status = "PENDING";
    i.dpd = late ? daysLate : 0;
  }

  const total = (c: WaterfallComponent) => items.reduce((a, i) => a + componentOutstanding(i, c, asOf), 0);
  const overdue = items.filter((i) => i.dpd > 0);
  return {
    installments: items,
    allocations,
    principalOutstanding: total("PRINCIPAL"),
    interestOutstanding: total("INTEREST"),
    feeOutstanding: total("FEE"),
    penaltyOutstanding: total("PENALTY"),
    loanBalance:
      total("PRINCIPAL") +
      total("PENALTY") +
      items.filter((i) => i.dueDate <= asOf).reduce((a, i) => a + componentOutstanding(i, "INTEREST", asOf) + componentOutstanding(i, "FEE", asOf), 0),
    overdueAmount: overdue.reduce((a, i) => a + i.outstanding, 0),
    arrearsAmount: items.filter((i) => i.dueDate < asOf).reduce((a, i) => a + i.outstanding, 0),
    maxDpd: overdue.reduce((a, i) => Math.max(a, i.dpd), 0),
    advanceCredit,
    totalPaid: posted.reduce((a, r) => a + r.amount, 0),
    nextDue: items.find((i) => i.outstanding > 0),
    settled: settled || items.every((i) => i.outstanding === 0),
  };
}

/** Penalty for an overdue installment per the contracted penalty rule. */
export function penaltyFor(rule: { type: "FLAT" | "PERCENT_OF_OVERDUE"; value: number }, overdue: Minor, mode: RoundingMode): Minor {
  if (rule.type === "FLAT") return rule.value;
  return roundMinor((overdue * rule.value) / 100, mode);
}

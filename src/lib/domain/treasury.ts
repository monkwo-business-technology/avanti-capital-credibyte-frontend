/**
 * Investments (investor funding), finance registers and statements, the loan portfolio register, and
 * legacy-register migration. All rates, rounding, recognition bases and policies come from business rules.
 */
import {
  activeSchedule,
  audit,
  block,
  DomainError,
  formatMoney,
  getProduct,
  guard,
  isServicing,
  lookupLabel,
  major,
  newId,
  nextSeq,
  positionOf,
  postRepayment,
  queueRequest,
  requestAppliers,
  requestRejecters,
  requireReason,
  today,
  workflowEnabled,
  type CommandResult,
  type Ctx,
} from "./commands";
import { addMonths, daysBetween, parseDate } from "./dates";
import { postDepositRefundJournal, postOpeningBalanceJournal } from "./journal";
import { percentOf, roundMinor, splitEven } from "./money";
import { roundToIncrement, ruleBool, ruleNumber, ruleRounding, ruleText } from "./rules";
import { frequencyMeta } from "./schedule";
import type {
  Borrower,
  Config,
  Db,
  FinanceEntry,
  FinanceEntryKind,
  FixedAsset,
  InstallmentPlan,
  Investment,
  InvestmentPayout,
  Investor,
  IsoDate,
  Loan,
  LoanMigration,
  Minor,
  Placement,
} from "./types";

// ===========================================================================
// Investments
// ===========================================================================

export function tenorToMonths(config: Config, tenor: { value: number; unit: string }): number {
  const unit = config.lookups.tenorUnits.find((u) => u.code === tenor.unit);
  const months = Number(unit?.meta?.months);
  if (!months) throw new DomainError(`Tenor unit "${tenor.unit}" is not configured.`);
  return tenor.value * months;
}

/**
 * One month of interest at an annual rate, unrounded, per the configured day-count basis (rule finance.interest.dayCount).
 * 30_360: annual ÷ 12. ACTUAL_365 / ACTUAL_360: days in `period` (YYYY-MM) ÷ 365 or 360; without a period the
 * average month (year ÷ 12) is used.
 */
export function monthlyInterestRaw(config: Config, amount: Minor, annualRatePercent: number, period?: string): number {
  const annual = (amount * annualRatePercent) / 100;
  const basis = ruleText(config, "finance.interest.dayCount");
  if (basis === "30_360") return annual / 12;
  const yearDays = basis === "ACTUAL_360" ? 360 : 365;
  const monthDays = period ? Number(periodBounds(period).end.slice(8, 10)) : 365 / 12;
  return (annual * monthDays) / yearDays;
}

/** Contractual monthly interest, rounded per the investment rounding rules. */
export function investmentMonthlyInterest(config: Config, amount: Minor, annualRate: number): Minor {
  return roundToIncrement(
    monthlyInterestRaw(config, amount, annualRate),
    ruleNumber(config, "investments.interest.roundingIncrement"),
    ruleRounding(config, "investments.interest.roundingMode"),
  );
}

export function buildPayouts(config: Config, amount: Minor, effectiveDate: IsoDate, tenorMonths: number, monthlyInterest: Minor, frequency: string): InvestmentPayout[] {
  const freq = config.lookups.investmentPayoutFrequencies.find((f) => f.code === frequency);
  if (!freq) throw new DomainError(`Payout frequency "${frequency}" is not configured.`);
  const every = Number(freq.meta?.months ?? 0) || tenorMonths;
  const out: InvestmentPayout[] = [];
  let month = 0;
  let no = 1;
  while (month < tenorMonths) {
    const span = Math.min(every, tenorMonths - month);
    month += span;
    out.push({ no: no++, dueDate: addMonths(effectiveDate, month), interest: monthlyInterest * span, principal: month >= tenorMonths ? amount : 0 });
  }
  return out;
}

export type InvestmentInput = {
  investorId: string;
  amount: Minor;
  effectiveDate: IsoDate;
  tenor: { value: number; unit: string };
  annualRate: number;
  payoutFrequency: string;
  accountOfficerId?: string;
  notes?: string;
};

export function validateInvestment(db: Db, input: InvestmentInput): string[] {
  const errors: string[] = [];
  const c = db.config;
  if (!db.investors.some((i) => i.id === input.investorId)) errors.push("Select an investor.");
  const min = ruleNumber(c, "investments.amount.min");
  if (input.amount < min) errors.push(`Minimum investment is ${formatMoney(c, min)}.`);
  const rateMin = ruleNumber(c, "investments.rate.min");
  const rateMax = ruleNumber(c, "investments.rate.max");
  if (input.annualRate < rateMin || input.annualRate > rateMax) errors.push(`Rate must be between ${rateMin}% and ${rateMax}% p.a.`);
  if (!(input.tenor.value > 0)) errors.push("Tenor must be greater than zero.");
  else {
    const months = tenorToMonths(c, input.tenor);
    const maxMonths = ruleNumber(c, "investments.tenor.maxMonths");
    if (months > maxMonths) errors.push(`Maximum tenor is ${maxMonths} months.`);
  }
  if (!c.lookups.investmentPayoutFrequencies.some((f) => f.code === input.payoutFrequency)) errors.push("Select a payout frequency.");
  return errors;
}

export type InvestorInput = Omit<Investor, "id" | "ref" | "status" | "createdAt" | "createdBy">;

export function createInvestor(ctx: Ctx, input: InvestorInput): CommandResult {
  guard(ctx, "investments.manage", "INVESTOR_CREATE", "Investor");
  if (!input.name.trim()) throw new DomainError("Investor name is required.");
  if (ctx.db.investors.some((i) => i.name.trim().toLowerCase() === input.name.trim().toLowerCase())) {
    block(ctx, "INVESTOR_CREATE", "Investor", input.name, input.name, `An investor named "${input.name}" already exists.`);
  }
  const investor: Investor = {
    ...input,
    name: input.name.trim(),
    id: newId(ctx.db, "inv"),
    ref: `${ruleText(ctx.db.config, "investments.investorRefPrefix")}${String(nextSeq(ctx.db, "investorRef")).padStart(5, "0")}`,
    status: "ACTIVE",
    createdAt: ctx.now,
    createdBy: ctx.actor.name,
  };
  ctx.db.investors.unshift(investor);
  audit(ctx, { action: "INVESTOR_CREATED", entityType: "Investor", entityId: investor.id, entityLabel: investor.ref, summary: `Registered investor ${investor.name} (${investor.ref})` });
  return { message: `Investor ${investor.ref} created.`, id: investor.id };
}

/** Books an investor's funding. Routed through the INVESTMENT_BOOKING approval workflow when enabled. */
export function bookInvestment(ctx: Ctx, input: InvestmentInput): CommandResult {
  guard(ctx, "investments.manage", "INVESTMENT_BOOK", "Investment");
  const errors = validateInvestment(ctx.db, input);
  if (errors.length) block(ctx, "INVESTMENT_BOOK", "Investment", "-", undefined, errors.join(" "));
  const c = ctx.db.config;
  const tenorMonths = tenorToMonths(c, input.tenor);
  const monthlyInterest = investmentMonthlyInterest(c, input.amount, input.annualRate);
  const investor = ctx.db.investors.find((i) => i.id === input.investorId)!;
  const inv: Investment = {
    id: newId(ctx.db, "ivt"),
    ref: `${ruleText(c, "investments.refPrefix")}${input.effectiveDate.slice(0, 4)}-${String(nextSeq(ctx.db, "investmentRef")).padStart(5, "0")}`,
    investorId: input.investorId,
    amount: input.amount,
    effectiveDate: input.effectiveDate,
    tenor: input.tenor,
    tenorMonths,
    annualRate: input.annualRate,
    maturityDate: addMonths(input.effectiveDate, tenorMonths),
    payoutFrequency: input.payoutFrequency,
    monthlyInterest,
    payouts: buildPayouts(c, input.amount, input.effectiveDate, tenorMonths, monthlyInterest, input.payoutFrequency),
    status: "PENDING_APPROVAL",
    accountOfficerId: input.accountOfficerId ?? investor.accountOfficerId,
    createdAt: ctx.now,
    createdBy: ctx.actor.name,
    notes: input.notes,
  };
  ctx.db.investments.unshift(inv);
  audit(ctx, {
    action: "INVESTMENT_BOOKED",
    entityType: "Investment",
    entityId: inv.id,
    entityLabel: inv.ref,
    summary: `Booked ${formatMoney(c, inv.amount)} from ${investor.name} at ${inv.annualRate}% p.a. for ${input.tenor.value} ${lookupLabel(c, "tenorUnits", input.tenor.unit).toLowerCase()}; monthly interest ${formatMoney(c, monthlyInterest)}`,
  });
  if (
    workflowEnabled(ctx.db, "INVESTMENT_BOOKING") &&
    queueRequest(ctx, { action: "INVESTMENT_BOOKING", entityType: "Investment", entityId: inv.id, entityLabel: inv.ref, summary: `Accept ${formatMoney(c, inv.amount)} investment from ${investor.name}`, payload: {}, context: { amount: major(ctx.db, inv.amount), tenorMonths } })
  ) {
    return { message: `Investment ${inv.ref} submitted for approval.`, pending: true, id: inv.id };
  }
  applyInvestmentActivation(ctx, inv);
  return { message: `Investment ${inv.ref} is active.`, id: inv.id };
}

function applyInvestmentActivation(ctx: Ctx, inv: Investment): CommandResult {
  inv.status = "ACTIVE";
  inv.approvedAt = ctx.now;
  audit(ctx, { action: "INVESTMENT_ACTIVATED", entityType: "Investment", entityId: inv.id, entityLabel: inv.ref, summary: `Investment ${inv.ref} activated`, changes: [{ field: "status", before: "PENDING_APPROVAL", after: "ACTIVE" }] });
  return { message: `Investment ${inv.ref} is active.` };
}

function getInvestment(db: Db, id: string): Investment {
  const inv = db.investments.find((i) => i.id === id);
  if (!inv) throw new DomainError("Investment not found.");
  return inv;
}

requestAppliers.INVESTMENT_BOOKING = (ctx, req) => applyInvestmentActivation(ctx, getInvestment(ctx.db, req.entityId));
requestRejecters.INVESTMENT_BOOKING = (ctx, req) => {
  const inv = getInvestment(ctx.db, req.entityId);
  inv.status = "REJECTED";
};

/** Interest earned to `asOf` (full months plus a day-proportional part of the current month). */
export function accruedInvestmentInterest(config: Config, inv: Investment, asOf: IsoDate): Minor {
  const end = asOf < inv.maturityDate ? asOf : inv.maturityDate;
  if (end <= inv.effectiveDate) return 0;
  let months = 0;
  while (months < inv.tenorMonths && addMonths(inv.effectiveDate, months + 1) <= end) months++;
  const periodStart = addMonths(inv.effectiveDate, months);
  const periodEnd = addMonths(inv.effectiveDate, months + 1);
  const part = months < inv.tenorMonths ? daysBetween(periodStart, end) / Math.max(1, daysBetween(periodStart, periodEnd)) : 0;
  return roundMinor(inv.monthlyInterest * (months + part), config.settings.roundingMode);
}

export function investmentPosition(db: Db, inv: Investment, asOf?: IsoDate) {
  const on = asOf ?? today(db);
  const paidInterest = inv.payouts.filter((p) => p.paidAt && p.paidAt <= on).reduce((a, p) => a + p.interest, 0);
  const paidPrincipal = inv.payouts.filter((p) => p.paidAt && p.paidAt <= on).reduce((a, p) => a + p.principal, 0);
  const accrued = inv.status === "LIQUIDATED" && inv.liquidation ? inv.liquidation.accruedInterest : accruedInvestmentInterest(db.config, inv, on);
  const principalOutstanding = inv.status === "LIQUIDATED" || inv.status === "ROLLED_OVER" ? 0 : inv.amount - paidPrincipal;
  const nextPayout = inv.payouts.find((p) => !p.paidAt);
  const duePayouts = inv.payouts.filter((p) => !p.paidAt && p.dueDate <= on);
  return { accrued, paidInterest, interestPayable: Math.max(0, accrued - paidInterest), principalOutstanding, nextPayout, duePayouts, daysToMaturity: daysBetween(on, inv.maturityDate) };
}

export function recordInvestmentPayout(ctx: Ctx, investmentId: string, payoutNo: number, input: { date: IsoDate; reference: string }): CommandResult {
  const inv = getInvestment(ctx.db, investmentId);
  guard(ctx, "investments.manage", "INVESTMENT_PAYOUT", "Investment", inv.id, inv.ref);
  if (inv.status !== "ACTIVE") throw new DomainError("Payouts can only be recorded on active investments.");
  const p = inv.payouts.find((x) => x.no === payoutNo);
  if (!p) throw new DomainError("Payout line not found.");
  if (p.paidAt) throw new DomainError("This payout is already recorded.");
  if (!input.reference.trim()) throw new DomainError("Payment reference is required.");
  if (inv.payouts.some((x) => x.reference?.toLowerCase() === input.reference.trim().toLowerCase())) throw new DomainError(`Reference "${input.reference}" is already used on this investment.`);
  const earlier = inv.payouts.find((x) => x.no < payoutNo && !x.paidAt);
  if (earlier) throw new DomainError(`Record payout #${earlier.no} first.`);
  const wht = percentOf(p.interest, ruleNumber(ctx.db.config, "investments.withholdingTax.rate"), ctx.db.config.settings.roundingMode);
  p.paidAt = input.date;
  p.reference = input.reference.trim();
  p.paidBy = ctx.actor.name;
  p.withholdingTax = wht;
  if (inv.payouts.every((x) => x.paidAt)) inv.status = "MATURED";
  audit(ctx, {
    action: "INVESTMENT_PAYOUT",
    entityType: "Investment",
    entityId: inv.id,
    entityLabel: inv.ref,
    summary: `Payout #${p.no}: interest ${formatMoney(ctx.db.config, p.interest)}${wht ? ` (WHT ${formatMoney(ctx.db.config, wht)})` : ""}${p.principal ? `, principal ${formatMoney(ctx.db.config, p.principal)}` : ""} paid on ${input.date} (ref ${p.reference})${inv.status === "MATURED" ? " — investment matured" : ""}`,
  });
  return { message: `Payout #${p.no} recorded.` };
}

export type LiquidationQuote = { date: IsoDate; principal: Minor; accruedInterest: Minor; interestPaid: Minor; penalty: Minor; payout: Minor };

export function liquidationQuote(db: Db, inv: Investment, date: IsoDate): LiquidationQuote {
  const pos = investmentPosition(db, inv, date);
  const unpaid = Math.max(0, pos.accrued - pos.paidInterest);
  const penalty = date < inv.maturityDate ? percentOf(unpaid, ruleNumber(db.config, "investments.earlyLiquidation.penaltyRate"), db.config.settings.roundingMode) : 0;
  return { date, principal: pos.principalOutstanding, accruedInterest: pos.accrued, interestPaid: pos.paidInterest, penalty, payout: pos.principalOutstanding + unpaid - penalty };
}

/** Early liquidation (INVESTMENT_LIQUIDATION workflow). Penalty rate is a business rule. */
export function liquidateInvestment(ctx: Ctx, investmentId: string, input: { date: IsoDate; reason: string }): CommandResult {
  const inv = getInvestment(ctx.db, investmentId);
  guard(ctx, "investments.manage", "INVESTMENT_LIQUIDATION", "Investment", inv.id, inv.ref);
  if (inv.status !== "ACTIVE") throw new DomainError("Only active investments can be liquidated.");
  const reason = requireReason(ctx, input.reason, "liquidation");
  const quote = liquidationQuote(ctx.db, inv, input.date);
  if (
    workflowEnabled(ctx.db, "INVESTMENT_LIQUIDATION") &&
    queueRequest(ctx, { action: "INVESTMENT_LIQUIDATION", entityType: "Investment", entityId: inv.id, entityLabel: inv.ref, summary: `Liquidate ${inv.ref}: pay out ${formatMoney(ctx.db.config, quote.payout)}`, payload: { date: input.date, reason }, context: { amount: major(ctx.db, quote.payout) } })
  ) {
    return { message: "Liquidation submitted for approval.", pending: true };
  }
  return applyLiquidation(ctx, inv, input.date, reason);
}

function applyLiquidation(ctx: Ctx, inv: Investment, date: IsoDate, reason: string): CommandResult {
  const q = liquidationQuote(ctx.db, inv, date);
  inv.status = "LIQUIDATED";
  inv.liquidation = { date, reason, accruedInterest: q.accruedInterest, penalty: q.penalty, payout: q.payout, by: ctx.actor.name, at: ctx.now };
  audit(ctx, {
    action: "INVESTMENT_LIQUIDATED",
    entityType: "Investment",
    entityId: inv.id,
    entityLabel: inv.ref,
    summary: `Liquidated on ${date}: principal ${formatMoney(ctx.db.config, q.principal)}, accrued interest ${formatMoney(ctx.db.config, q.accruedInterest)}, penalty ${formatMoney(ctx.db.config, q.penalty)}, payout ${formatMoney(ctx.db.config, q.payout)}`,
    reason,
  });
  return { message: `${inv.ref} liquidated; payout ${formatMoney(ctx.db.config, q.payout)}.` };
}

requestAppliers.INVESTMENT_LIQUIDATION = (ctx, req) => {
  const p = req.payload as { date: IsoDate; reason: string };
  return applyLiquidation(ctx, getInvestment(ctx.db, req.entityId), p.date, p.reason);
};

/** Rolls a maturing investment into a new one (optionally capitalising unpaid interest). */
export function rolloverInvestment(ctx: Ctx, investmentId: string, input: { tenor: { value: number; unit: string }; annualRate: number; capitalizeInterest: boolean; payoutFrequency?: string }): CommandResult {
  const inv = getInvestment(ctx.db, investmentId);
  guard(ctx, "investments.manage", "INVESTMENT_ROLLOVER", "Investment", inv.id, inv.ref);
  if (inv.status !== "ACTIVE") throw new DomainError("Only active investments can be rolled over.");
  const windowDays = ruleNumber(ctx.db.config, "investments.rollover.windowDays");
  if (daysBetween(today(ctx.db), inv.maturityDate) > windowDays) throw new DomainError(`Rollover opens ${windowDays} day(s) before maturity (${inv.maturityDate}).`);
  const pos = investmentPosition(ctx.db, inv, inv.maturityDate);
  const amount = inv.amount + (input.capitalizeInterest ? pos.interestPayable : 0);
  const result = bookInvestment(ctx, { investorId: inv.investorId, amount, effectiveDate: inv.maturityDate, tenor: input.tenor, annualRate: input.annualRate, payoutFrequency: input.payoutFrequency ?? inv.payoutFrequency, accountOfficerId: inv.accountOfficerId, notes: `Rollover of ${inv.ref}` });
  const next = getInvestment(ctx.db, result.id!);
  next.rolledFromId = inv.id;
  inv.status = "ROLLED_OVER";
  audit(ctx, { action: "INVESTMENT_ROLLED_OVER", entityType: "Investment", entityId: inv.id, entityLabel: inv.ref, summary: `Rolled over into ${next.ref} for ${formatMoney(ctx.db.config, amount)}` });
  return { ...result, message: `${inv.ref} rolled over into ${next.ref}. ${result.message}` };
}

/** Investments carried on the balance sheet at `asOf`. */
function investmentOutstandingAt(inv: Investment, asOf: IsoDate): boolean {
  if (inv.status === "PENDING_APPROVAL" || inv.status === "REJECTED") return false;
  if (inv.effectiveDate > asOf) return false;
  if (inv.liquidation && inv.liquidation.date <= asOf) return false;
  const lastPaid = inv.payouts.find((p) => p.principal > 0)?.paidAt;
  if (lastPaid && lastPaid <= asOf) return false;
  if (inv.status === "ROLLED_OVER" && inv.maturityDate <= asOf) return false;
  return true;
}

// ===========================================================================
// Finance registers
// ===========================================================================

export type FinanceEntryInput = { kind: FinanceEntryKind; period: string; date: IsoDate; category: string; amount: Minor; description: string; reference?: string };

const kindCategory: Record<FinanceEntryKind, "expenseCategories" | "incomeCategories" | null> = { EXPENSE: "expenseCategories", OTHER_INCOME: "incomeCategories", BANK_BALANCE: null };

export function recordFinanceEntry(ctx: Ctx, input: FinanceEntryInput): CommandResult {
  guard(ctx, "finance.manage", "FINANCE_ENTRY", "FinanceEntry");
  if (!/^\d{4}-\d{2}$/.test(input.period)) throw new DomainError("Period must be YYYY-MM.");
  const cat = kindCategory[input.kind];
  if (cat && !ctx.db.config.lookups[cat].some((l) => l.code === input.category)) throw new DomainError("Select a configured category.");
  if (input.kind !== "BANK_BALANCE" && input.amount <= 0) throw new DomainError("Amount must be greater than zero.");
  const entry: FinanceEntry = { id: newId(ctx.db, "fin"), ...input, createdBy: ctx.actor.name, createdAt: ctx.now };
  ctx.db.financeEntries.unshift(entry);
  audit(ctx, {
    action: `FINANCE_${input.kind}`,
    entityType: "FinanceEntry",
    entityId: entry.id,
    entityLabel: input.period,
    summary: `${input.kind === "BANK_BALANCE" ? "Bank balance" : lookupLabel(ctx.db.config, cat!, input.category)} ${formatMoney(ctx.db.config, input.amount)} for ${input.period}${input.description ? ` — ${input.description}` : ""}`,
  });
  return { message: "Entry recorded.", id: entry.id };
}

export function reverseFinanceEntry(ctx: Ctx, entryId: string, reason: string): CommandResult {
  guard(ctx, "finance.manage", "FINANCE_ENTRY_REVERSE", "FinanceEntry", entryId);
  const e = ctx.db.financeEntries.find((x) => x.id === entryId);
  if (!e) throw new DomainError("Entry not found.");
  if (e.reversed) throw new DomainError("Entry is already reversed.");
  const text = requireReason(ctx, reason, "reversal");
  e.reversed = { by: ctx.actor.name, at: ctx.now, reason: text };
  audit(ctx, { action: "FINANCE_ENTRY_REVERSED", entityType: "FinanceEntry", entityId: e.id, entityLabel: e.period, summary: `Reversed ${e.kind.toLowerCase()} entry ${formatMoney(ctx.db.config, e.amount)} (${e.period})`, reason: text });
  return { message: "Entry reversed." };
}

export type PlacementInput = Omit<Placement, "id" | "ref" | "status" | "createdBy" | "createdAt">;

export function recordPlacement(ctx: Ctx, input: PlacementInput): CommandResult {
  guard(ctx, "finance.manage", "PLACEMENT_CREATE", "Placement");
  if (input.amount <= 0) throw new DomainError("Placement amount must be greater than zero.");
  if (input.maturityDate <= input.startDate) throw new DomainError("Maturity must be after the start date.");
  const p: Placement = { ...input, id: newId(ctx.db, "plc"), ref: `${ruleText(ctx.db.config, "finance.placementRefPrefix")}${String(nextSeq(ctx.db, "placementRef")).padStart(4, "0")}`, status: "ACTIVE", createdBy: ctx.actor.name, createdAt: ctx.now };
  ctx.db.placements.unshift(p);
  audit(ctx, { action: "PLACEMENT_CREATED", entityType: "Placement", entityId: p.id, entityLabel: p.ref, summary: `Placement ${formatMoney(ctx.db.config, p.amount)} with ${lookupLabel(ctx.db.config, "placementInstitutions", p.institution)} from ${p.startDate} to ${p.maturityDate}` });
  return { message: `Placement ${p.ref} recorded.`, id: p.id };
}

export function closePlacement(ctx: Ctx, placementId: string, status: "MATURED" | "TERMINATED"): CommandResult {
  guard(ctx, "finance.manage", "PLACEMENT_CLOSE", "Placement", placementId);
  const p = ctx.db.placements.find((x) => x.id === placementId);
  if (!p) throw new DomainError("Placement not found.");
  p.status = status;
  audit(ctx, { action: "PLACEMENT_CLOSED", entityType: "Placement", entityId: p.id, entityLabel: p.ref, summary: `Placement ${p.ref} marked ${status.toLowerCase()}` });
  return { message: `Placement ${p.ref} ${status.toLowerCase()}.` };
}

export type FixedAssetInput = Omit<FixedAsset, "id" | "status" | "createdBy" | "createdAt">;

export function recordFixedAsset(ctx: Ctx, input: FixedAssetInput): CommandResult {
  guard(ctx, "finance.manage", "FIXED_ASSET_CREATE", "FixedAsset");
  if (input.cost <= 0) throw new DomainError("Cost must be greater than zero.");
  if (!(input.usefulLifeMonths > 0)) throw new DomainError("Useful life must be at least one month.");
  const a: FixedAsset = { ...input, id: newId(ctx.db, "fa"), status: "IN_USE", createdBy: ctx.actor.name, createdAt: ctx.now };
  ctx.db.fixedAssets.unshift(a);
  audit(ctx, { action: "FIXED_ASSET_CREATED", entityType: "FixedAsset", entityId: a.id, entityLabel: a.name, summary: `Fixed asset ${a.name} at cost ${formatMoney(ctx.db.config, a.cost)}` });
  return { message: "Fixed asset recorded.", id: a.id };
}

export function disposeFixedAsset(ctx: Ctx, assetId: string): CommandResult {
  guard(ctx, "finance.manage", "FIXED_ASSET_DISPOSE", "FixedAsset", assetId);
  const a = ctx.db.fixedAssets.find((x) => x.id === assetId);
  if (!a) throw new DomainError("Fixed asset not found.");
  a.status = "DISPOSED";
  audit(ctx, { action: "FIXED_ASSET_DISPOSED", entityType: "FixedAsset", entityId: a.id, entityLabel: a.name, summary: `Fixed asset ${a.name} disposed` });
  return { message: `${a.name} disposed.` };
}

/** Straight-line monthly depreciation and accumulated depreciation to `asOf`. */
export function assetDepreciation(a: FixedAsset, asOf: IsoDate, config: Config) {
  const monthly = roundMinor(a.cost / a.usefulLifeMonths, config.settings.roundingMode);
  let months = 0;
  while (months < a.usefulLifeMonths && addMonths(a.acquiredOn, months + 1) <= asOf) months++;
  const accumulated = Math.min(a.cost, monthly * months);
  return { monthly, accumulated, netBookValue: a.cost - accumulated };
}

// ===========================================================================
// Statements
// ===========================================================================

export function periodBounds(period: string): { start: IsoDate; end: IsoDate } {
  const start = `${period}-01`;
  const end = addMonths(start, 1);
  const d = parseDate(end);
  d.setUTCDate(0);
  return { start, end: d.toISOString().slice(0, 10) };
}

/** Monthly contractual interest of a loan (FLAT: on original principal; others: interest due in the month). */
function loanInterestForPeriod(db: Db, loan: Loan, start: IsoDate, end: IsoDate): Minor {
  const basis = ruleText(db.config, "finance.revenue.recognition");
  const algorithm = db.config.lookups.interestMethods.find((m) => m.code === loan.terms.interestMethod)?.meta?.algorithm;
  const gross = loan.disbursement?.gross ?? 0;
  if (basis === "MONTHLY_CONTRACTUAL" && algorithm === "FLAT") return roundMinor(monthlyInterestRaw(db.config, gross, loan.terms.annualRate, start.slice(0, 7)), db.config.settings.roundingMode);
  // Interest of installments falling due in the period (contractual schedule — migrated loans use the original contract).
  const contract = loan.migration ? loan.schedules.find((s) => s.version === 1) : activeSchedule(loan);
  const due = (contract?.installments ?? []).filter((i) => i.no > 0 && i.dueDate >= start && i.dueDate <= end).reduce((a, i) => a + i.interest, 0);
  return due;
}

export type StatementLine = { key: string; label: string; amount: Minor; detail?: { label: string; amount: Minor }[] };

export type IncomeStatement = {
  period: string;
  start: IsoDate;
  end: IsoDate;
  interestIncome: Minor;
  feeIncome: Minor;
  penaltyIncome: Minor;
  grossRevenue: Minor;
  investmentCost: Minor;
  netRevenue: Minor;
  otherIncome: StatementLine[];
  grossIncome: Minor;
  expenses: StatementLine[];
  provision: { rate: number; basis: string; baseAmount: Minor; amount: Minor };
  totalExpenses: Minor;
  netIncome: Minor;
  tax: { rate: number; amount: Minor };
  netIncomeAfterTax: Minor;
  loanBreakdown: { loanId: string; ref: string; borrower: string; amount: Minor }[];
  investmentBreakdown: { investmentId: string; ref: string; investor: string; amount: Minor }[];
};

const activeEntries = (db: Db, kind: FinanceEntryKind, period: string) => db.financeEntries.filter((e) => e.kind === kind && e.period === period && !e.reversed);

export function incomeStatement(db: Db, period: string): IncomeStatement {
  const { start, end } = periodBounds(period);
  const c = db.config;
  const mode = c.settings.roundingMode;

  const loanBreakdown: IncomeStatement["loanBreakdown"] = [];
  let feeIncome = 0;
  let penaltyIncome = 0;
  for (const loan of db.loans) {
    if (!loan.disbursement || loan.disbursement.date > end || loan.status === "WRITTEN_OFF") continue;
    const pos = positionOf(db, loan, end);
    const closedBefore = loan.closedAt && loan.closedAt.slice(0, 10) < start;
    if (!pos || closedBefore || (pos.principalOutstanding <= 0 && !(loan.closedAt && loan.closedAt.slice(0, 10) <= end))) continue;
    const interest = loanInterestForPeriod(db, loan, start, end);
    if (interest > 0) loanBreakdown.push({ loanId: loan.id, ref: loan.ref, borrower: db.borrowers.find((b) => b.id === loan.borrowerId)?.name ?? "", amount: interest });
    if (!loan.migration && loan.disbursement.date >= start) feeIncome += loan.disbursement.fees;
    penaltyIncome += loan.repayments.filter((r) => r.status === "POSTED" && r.date >= start && r.date <= end).reduce((a, r) => a + r.allocation.penalty, 0);
  }
  const interestIncome = loanBreakdown.reduce((a, l) => a + l.amount, 0);
  const grossRevenue = interestIncome + feeIncome + penaltyIncome;

  const investmentBreakdown: IncomeStatement["investmentBreakdown"] = [];
  for (const inv of db.investments) {
    if (!investmentOutstandingAt(inv, end) && !(inv.liquidation && inv.liquidation.date >= start)) continue;
    if (inv.effectiveDate > end || inv.maturityDate < start) continue;
    investmentBreakdown.push({ investmentId: inv.id, ref: inv.ref, investor: db.investors.find((i) => i.id === inv.investorId)?.name ?? "", amount: inv.monthlyInterest });
  }
  const investmentCost = investmentBreakdown.reduce((a, l) => a + l.amount, 0);
  const netRevenue = grossRevenue - investmentCost;

  const otherIncome = groupEntries(c, activeEntries(db, "OTHER_INCOME", period), "incomeCategories");
  if (ruleText(c, "finance.placementIncome.source") === "ACCRUED_FROM_REGISTER") {
    const accrued = db.placements.filter((p) => p.status === "ACTIVE" && p.startDate <= end && p.maturityDate >= start).reduce((a, p) => a + roundMinor(monthlyInterestRaw(c, p.amount, p.annualRate ?? 0, period), c.settings.roundingMode), 0);
    if (accrued) otherIncome.push({ key: "PLACEMENT_ACCRUED", label: "Placement income (accrued)", amount: accrued });
  }
  const grossIncome = netRevenue + otherIncome.reduce((a, l) => a + l.amount, 0);

  const expenses = groupEntries(c, activeEntries(db, "EXPENSE", period), "expenseCategories");
  if (ruleText(c, "finance.depreciation.source") === "COMPUTED_FROM_REGISTER") {
    const dep = db.fixedAssets.filter((a) => a.status === "IN_USE" && a.acquiredOn <= end).reduce((a, x) => a + assetDepreciation(x, end, c).monthly, 0);
    if (dep) expenses.push({ key: "DEPRECIATION_COMPUTED", label: "Depreciation (computed)", amount: dep });
  }
  const provisionRate = ruleNumber(c, "finance.loanProvision.rate");
  const provisionBasis = ruleText(c, "finance.loanProvision.basis");
  const position = financialPositionCore(db, end);
  const baseAmount = provisionBasis === "GROSS_INCOME" ? grossIncome : provisionBasis === "LOANS_AND_ADVANCES" ? position.loansAndAdvances : position.overdueLoans;
  const provision = Math.max(0, percentOf(baseAmount, provisionRate, mode));
  const totalExpenses = expenses.reduce((a, l) => a + l.amount, 0) + provision;
  const netIncome = grossIncome - totalExpenses;
  const taxRate = ruleNumber(c, "finance.tax.rate");
  const tax = netIncome > 0 ? percentOf(netIncome, taxRate, mode) : 0;
  return {
    period,
    start,
    end,
    interestIncome,
    feeIncome,
    penaltyIncome,
    grossRevenue,
    investmentCost,
    netRevenue,
    otherIncome,
    grossIncome,
    expenses,
    provision: { rate: provisionRate, basis: provisionBasis, baseAmount, amount: provision },
    totalExpenses,
    netIncome,
    tax: { rate: taxRate, amount: tax },
    netIncomeAfterTax: netIncome - tax,
    loanBreakdown,
    investmentBreakdown,
  };
}

function groupEntries(c: Config, entries: FinanceEntry[], category: "expenseCategories" | "incomeCategories"): StatementLine[] {
  const order = c.lookups[category].map((l) => l.code);
  const map = new Map<string, StatementLine>();
  for (const e of entries) {
    const line = map.get(e.category) ?? { key: e.category, label: lookupLabel(c, category, e.category), amount: 0, detail: [] };
    line.amount += e.amount;
    line.detail!.push({ label: e.description || e.date, amount: e.amount });
    map.set(e.category, line);
  }
  return [...map.values()].sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
}

function financialPositionCore(db: Db, asOf: IsoDate) {
  let loansAndAdvances = 0;
  let overdueLoans = 0;
  for (const loan of db.loans) {
    if (!loan.disbursement || loan.disbursement.date > asOf || loan.status === "WRITTEN_OFF") continue;
    const pos = positionOf(db, loan, asOf);
    if (!pos) continue;
    loansAndAdvances += pos.loanBalance;
    overdueLoans += pos.overdueAmount;
  }
  return { loansAndAdvances, overdueLoans };
}

export type FinancialPosition = {
  asOf: IsoDate;
  bankBalance: Minor;
  bankBalancePeriod?: string;
  loansAndAdvances: Minor;
  placements: Minor;
  totalCurrentAssets: Minor;
  fixedAssets: { id: string; name: string; category: string; amount: Minor }[];
  fixedAssetsPresentation: string;
  totalFixedAssets: Minor;
  totalAssets: Minor;
  investments: Minor;
  securityDeposits: Minor;
  totalLiabilities: Minor;
  capital: Minor;
  totalFundingAndCapital: Minor;
};

export function financialPosition(db: Db, period: string): FinancialPosition {
  const { end } = periodBounds(period);
  const c = db.config;
  const bank = db.financeEntries.filter((e) => e.kind === "BANK_BALANCE" && !e.reversed && e.period <= period).sort((a, b) => (a.period === b.period ? b.createdAt.localeCompare(a.createdAt) : b.period.localeCompare(a.period)))[0];
  const core = financialPositionCore(db, end);
  const placements = db.placements.filter((p) => p.startDate <= end && (p.status === "ACTIVE" || p.maturityDate > end)).reduce((a, p) => a + p.amount, 0);
  const presentation = ruleText(c, "finance.fixedAssets.presentation");
  const fixedAssets = db.fixedAssets
    .filter((a) => a.acquiredOn <= end && a.status === "IN_USE")
    .map((a) => ({ id: a.id, name: a.name, category: a.category, amount: presentation === "NET_BOOK_VALUE" ? assetDepreciation(a, end, db.config).netBookValue : a.cost }));
  const totalFixedAssets = fixedAssets.reduce((a, x) => a + x.amount, 0);
  const bankBalance = bank?.amount ?? 0;
  const totalCurrentAssets = bankBalance + core.loansAndAdvances + placements;
  const totalAssets = totalCurrentAssets + totalFixedAssets;
  const investments = db.investments.filter((i) => investmentOutstandingAt(i, end)).reduce((a, i) => a + i.amount, 0);
  const securityDeposits = db.loans.filter((l) => l.securityDeposit?.status === "HELD" && (l.disbursement?.date ?? "") <= end).reduce((a, l) => a + (l.securityDeposit?.amount ?? 0), 0);
  const totalLiabilities = investments + securityDeposits;
  return {
    asOf: end,
    bankBalance,
    bankBalancePeriod: bank?.period,
    loansAndAdvances: core.loansAndAdvances,
    placements,
    totalCurrentAssets,
    fixedAssets,
    fixedAssetsPresentation: presentation,
    totalFixedAssets,
    totalAssets,
    investments,
    securityDeposits,
    totalLiabilities,
    // Capital is presented as the balancing figure (assets less funding liabilities).
    capital: totalAssets - totalLiabilities,
    totalFundingAndCapital: totalAssets,
  };
}

// ===========================================================================
// Loan portfolio register (the lender's working sheet)
// ===========================================================================

export type LoanRegisterRow = {
  sn: string;
  loanId: string;
  ref: string;
  name: string;
  borrowerId: string;
  loanAmount: Minor;
  loanDate?: IsoDate;
  tenorMonths: number;
  monthlyRate: number;
  interestAmount: Minor;
  maturityDate?: IsoDate;
  instalment: Minor;
  status: string;
  principalBalance: Minor;
  phone: string;
  loanBalance: Minor;
  overdue: Minor;
  dpd: number;
  securityDeposit: Minor;
  accountOfficer?: string;
  accountOfficerId?: string;
  exceptions: number;
};

export function loanRegister(db: Db, asOf?: IsoDate): LoanRegisterRow[] {
  const on = asOf ?? today(db);
  const rows: LoanRegisterRow[] = [];
  let seq = 0;
  const loans = db.loans.filter((l) => l.disbursement && l.status !== "CANCELLED").sort((a, b) => (a.migration?.sourceRow ?? "z").localeCompare(b.migration?.sourceRow ?? "z", undefined, { numeric: true }) || a.disbursement!.date.localeCompare(b.disbursement!.date));
  for (const loan of loans) {
    seq += 1;
    const pos = positionOf(db, loan, on);
    const borrower = db.borrowers.find((b) => b.id === loan.borrowerId);
    const officer = db.users.find((u) => u.id === (loan.accountOfficerId ?? borrower?.accountOfficerId));
    const freq = frequencyMeta(db.config, loan.terms.frequency);
    const contract = loan.migration ? loan.schedules.find((s) => s.version === 1) : loan.schedules.find((s) => s.version >= 1);
    const first = contract?.installments.find((i) => i.no === 1);
    const monthsPerPeriod = 12 / freq.periodsPerYear;
    rows.push({
      sn: loan.migration?.sourceRow ?? String(seq),
      loanId: loan.id,
      ref: loan.ref,
      name: borrower?.name ?? "",
      borrowerId: loan.borrowerId,
      loanAmount: loan.disbursement!.gross,
      loanDate: loan.disbursement!.date,
      tenorMonths: Math.round(loan.tenure * monthsPerPeriod),
      monthlyRate: loan.terms.annualRate / 12,
      interestAmount: loanInterestForPeriod(db, loan, on.slice(0, 8) + "01", periodBounds(on.slice(0, 7)).end) || roundMinor(monthlyInterestRaw(db.config, loan.disbursement!.gross, loan.terms.annualRate, on.slice(0, 7)), db.config.settings.roundingMode),
      maturityDate: contract?.installments.filter((i) => i.no > 0).at(-1)?.dueDate,
      instalment: first ? roundToIncrement(first.principal + first.interest + first.fee, ruleNumber(db.config, "loans.register.instalmentRoundingIncrement"), ruleRounding(db.config, "loans.register.instalmentRoundingMode")) : 0,
      status: loan.status,
      principalBalance: pos?.principalOutstanding ?? 0,
      phone: borrower?.phone ?? "",
      loanBalance: pos?.loanBalance ?? 0,
      overdue: pos?.overdueAmount ?? 0,
      dpd: pos?.maxDpd ?? 0,
      securityDeposit: loan.securityDeposit?.status === "HELD" ? loan.securityDeposit.amount : 0,
      accountOfficer: officer?.alias ?? officer?.name ?? loan.migration?.accountOfficerName,
      accountOfficerId: officer?.id,
      exceptions: loan.migration?.exceptions.length ?? 0,
    });
  }
  return rows;
}

export function securityDepositAction(ctx: Ctx, loanId: string, action: "REFUND" | "APPLY", reference: string): CommandResult {
  const loan = ctx.db.loans.find((l) => l.id === loanId);
  if (!loan) throw new DomainError("Loan not found.");
  guard(ctx, action === "REFUND" ? "disbursements.execute" : "repayments.post", "SECURITY_DEPOSIT", "Loan", loan.id, loan.ref);
  const dep = loan.securityDeposit;
  if (!dep || dep.status !== "HELD") throw new DomainError("No security deposit is held on this loan.");
  if (action === "REFUND" && isServicing(loan) && !ruleBool(ctx.db.config, "loans.securityDeposit.refundBeforeClosure")) throw new DomainError("The deposit can be refunded once the loan is closed.");
  if (!reference.trim()) throw new DomainError("Reference is required.");
  if (action === "APPLY" && !isServicing(loan)) throw new DomainError("A deposit can only be applied to an active loan; refund it instead.");
  dep.status = action === "REFUND" ? "REFUNDED" : "APPLIED";
  dep.settledAt = ctx.now;
  dep.settledBy = ctx.actor.name;
  audit(ctx, { action: `SECURITY_DEPOSIT_${action}`, entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Security deposit ${formatMoney(ctx.db.config, dep.amount)} ${action === "REFUND" ? "refunded to borrower" : "applied to loan balance"} (ref ${reference})` });
  if (action === "REFUND") postDepositRefundJournal(ctx, loan, today(ctx.db), dep.amount, reference.trim());
  if (action === "APPLY") {
    // Applying the deposit is a repayment from the held funds, allocated through the loan's waterfall.
    postRepayment(ctx, loan.id, { date: today(ctx.db), amount: dep.amount, method: ruleText(ctx.db.config, "loans.securityDeposit.applyPaymentMethod"), reference: reference.trim() });
    return { message: `Security deposit of ${formatMoney(ctx.db.config, dep.amount)} applied to ${loan.ref} as repayment ${reference.trim()}.` };
  }
  return { message: `Security deposit of ${formatMoney(ctx.db.config, dep.amount)} refunded.` };
}

// ===========================================================================
// Legacy register migration
// ===========================================================================

export type LegacyLoanRow = {
  sn: string;
  name: string;
  amount: Minor;
  loanDateRaw: string;
  tenorRaw: string;
  monthlyRatePercent: number;
  interestAmount: Minor;
  maturityRaw: string;
  instalment: Minor;
  status: string;
  principalBalance: Minor;
  phone: string;
  loanBalance: Minor;
  securityDeposit: Minor;
  accountOfficer: string;
  borrowerType?: string;
};

/** Parses "6 months", "5 nonths", "1 year", "2 yrs" into a number of months, using the configured tenor units. */
export function parseTenor(config: Config, raw: string): { months: number; value: number; unit: string; note?: string } {
  const m = raw.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*([a-z]+)/);
  if (!m) throw new DomainError(`Cannot read tenor "${raw}".`);
  const value = Number(m[1]);
  const word = m[2];
  const unit = config.lookups.tenorUnits.find((u) => {
    const aliases = String(u.meta?.aliases ?? "").split(",").map((a) => a.trim()).filter(Boolean);
    return [u.code.toLowerCase(), u.label.toLowerCase(), ...aliases].some((a) => a && (word === a || word.startsWith(a)));
  });
  if (unit) return { months: value * Number(unit.meta?.months), value, unit: unit.code };
  // Tolerate one-letter typos ("nonths") by edit distance against unit labels.
  const fuzzy = config.lookups.tenorUnits.find((u) => editDistance(word, u.label.toLowerCase()) <= 1);
  if (fuzzy) return { months: value * Number(fuzzy.meta?.months), value, unit: fuzzy.code, note: `Tenor "${raw}" read as ${value} ${fuzzy.label.toLowerCase()}.` };
  throw new DomainError(`Cannot read tenor unit in "${raw}".`);
}

function editDistance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}

function dateCandidates(raw: string): { iso: IsoDate; format: "D/M" | "M/D" }[] {
  const m = raw.trim().replace(/[.,-]/g, "/").match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!m) return [];
  const [a, b, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const out: { iso: IsoDate; format: "D/M" | "M/D" }[] = [];
  const mk = (d: number, mo: number) => (mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null);
  const dm = mk(a, b);
  const md = mk(b, a);
  if (dm) out.push({ iso: dm, format: "D/M" });
  if (md && md !== dm) out.push({ iso: md, format: "M/D" });
  return out;
}

/**
 * Resolves a legacy loan date written as D/M/Y or M/D/Y by choosing the reading whose date plus the tenor equals
 * the stated maturity date (also read either way). Returns the chosen dates and a note when M/D was used or no
 * reading reconciles.
 */
export function resolveLegacyDates(loanRaw: string, maturityRaw: string, tenorMonths: number) {
  const loans = dateCandidates(loanRaw);
  const mats = dateCandidates(maturityRaw);
  for (const l of loans) for (const m of mats) if (addMonths(l.iso, tenorMonths) === m.iso) {
    const notes: string[] = [];
    if (l.format === "M/D") notes.push(`Loan date "${loanRaw}" read as month/day (${l.iso}) — the only reading consistent with the tenor and maturity.`);
    if (m.format === "M/D") notes.push(`Maturity date "${maturityRaw}" read as month/day (${m.iso}).`);
    return { loanDate: l.iso, maturityDate: m.iso, notes };
  }
  const l = loans[0];
  if (!l) throw new DomainError(`Cannot read loan date "${loanRaw}".`);
  const computed = addMonths(l.iso, tenorMonths);
  return { loanDate: l.iso, maturityDate: computed, notes: [`Loan date "${loanRaw}" and maturity "${maturityRaw}" do not reconcile with a ${tenorMonths}-month tenor under either date format; using ${l.iso} → ${computed}.`] };
}

export type MigrationOptions = { source: string; cutoverDate: IsoDate; productId: string };

/**
 * Imports a legacy loan as an opening position at the cut-over date: principal balance and loan balance are
 * taken from the register (the difference is carried as opening interest receivable), the contractual schedule is
 * kept for reference, and every inconsistency found is recorded as a migration exception.
 */
export function importLegacyLoan(ctx: Ctx, row: LegacyLoanRow, opts: MigrationOptions): CommandResult {
  guard(ctx, "migration.import", "MIGRATION_IMPORT", "Loan", row.sn, row.name);
  const c = ctx.db.config;
  const product = getProduct(ctx.db, opts.productId);
  const exceptions: string[] = [];
  const tenor = parseTenor(c, row.tenorRaw);
  if (tenor.note) exceptions.push(tenor.note);
  const freq = frequencyMeta(c, product.frequency);
  const n = Math.round((tenor.months * freq.periodsPerYear) / 12);
  const dates = resolveLegacyDates(row.loanDateRaw, row.maturityRaw, tenor.months);
  exceptions.push(...dates.notes);
  const annualRate = row.monthlyRatePercent * 12;
  const monthlyInterest = roundMinor(monthlyInterestRaw(c, row.amount, annualRate), c.settings.roundingMode);
  if (Math.abs(monthlyInterest - row.interestAmount) > ruleNumber(c, "migration.tolerance")) exceptions.push(`Interest amount ${formatMoney(c, row.interestAmount)} differs from ${row.monthlyRatePercent}% of principal (${formatMoney(c, monthlyInterest)}).`);
  const principalPerInstalment = row.amount / n;
  const expectedInstalment = principalPerInstalment + monthlyInterest;
  if (Math.abs(expectedInstalment - row.instalment) > ruleNumber(c, "migration.tolerance")) exceptions.push(`Instalment ${formatMoney(c, row.instalment)} differs from principal ÷ tenor + interest (${formatMoney(c, roundMinor(expectedInstalment, c.settings.roundingMode))}).`);
  const paid = Math.round((row.amount - row.principalBalance) / principalPerInstalment);
  if (Math.abs(row.amount - paid * principalPerInstalment - row.principalBalance) > ruleNumber(c, "migration.tolerance")) exceptions.push(`Principal balance ${formatMoney(c, row.principalBalance)} is not a whole number of instalments paid.`);
  const expectedDeposit = product.securityDepositPercent ? percentOf(row.amount, product.securityDepositPercent, c.settings.roundingMode) : 0;
  if (row.securityDeposit !== expectedDeposit) exceptions.push(`Security deposit ${formatMoney(c, row.securityDeposit)} differs from the product's ${product.securityDepositPercent ?? 0}% (${formatMoney(c, expectedDeposit)}).`);
  const openingReceivable = row.loanBalance - row.principalBalance;
  if (openingReceivable < 0) exceptions.push(`Loan balance is below principal balance by ${formatMoney(c, -openingReceivable)}.`);

  // Contractual schedule (reference) and the migration opening schedule (active).
  const contractual: InstallmentPlan[] = [];
  const principalParts = splitEven(row.amount, n, c.settings.roundingMode);
  let open = row.amount;
  for (let k = 1; k <= n; k++) {
    contractual.push({ no: k, dueDate: addMonths(dates.loanDate, (12 / freq.periodsPerYear) * k), openingBalance: open, principal: principalParts[k - 1], interest: monthlyInterest * (12 / freq.periodsPerYear), fee: 0, closingBalance: open - principalParts[k - 1], penalty: 0, penaltyWaived: 0 });
    open -= principalParts[k - 1];
  }
  const remaining = contractual.slice(paid);
  const remainingPrincipal = splitEven(row.principalBalance, Math.max(1, remaining.length), c.settings.roundingMode);
  let bal = row.principalBalance;
  const opening: InstallmentPlan[] = remaining.map((i, idx) => {
    const p = remainingPrincipal[idx];
    const plan: InstallmentPlan = { ...i, openingBalance: bal, principal: p, interest: i.dueDate <= opts.cutoverDate ? 0 : i.interest, closingBalance: bal - p };
    bal -= p;
    return plan;
  });
  const pastDue = remaining.filter((i) => i.dueDate <= opts.cutoverDate);
  if (pastDue.length && row.status.trim().toLowerCase() === ruleText(c, "migration.performingStatusLabel").toLowerCase()) {
    exceptions.push(`Register status is "${row.status}" but ${pastDue.length} contractual instalment(s) due on or before ${opts.cutoverDate} are unpaid (${pastDue.map((i) => i.dueDate).join(", ")}). Confirm repayment dates or rescheduling.`);
  }
  opening.push({ no: 0, dueDate: opts.cutoverDate, openingBalance: 0, principal: 0, interest: Math.max(0, openingReceivable), fee: 0, closingBalance: 0, penalty: 0, penaltyWaived: 0 });

  // Borrower (matched by name) — identifiers are not in the register.
  let borrower = ctx.db.borrowers.find((b) => b.name.trim().toLowerCase() === row.name.trim().toLowerCase());
  const officer = ctx.db.users.find((u) => (u.alias ?? "").toLowerCase() === row.accountOfficer.trim().toLowerCase());
  if (!officer && row.accountOfficer.trim()) exceptions.push(`Account officer "${row.accountOfficer}" does not match any user; kept as text until a user with that alias exists.`);
  if (!borrower) {
    const s = c.settings;
    borrower = {
      id: newId(ctx.db, "bor"),
      ref: `${s.borrowerRefPrefix}${String(nextSeq(ctx.db, "borrowerRef")).padStart(6, "0")}`,
      type: row.borrowerType ?? ruleText(c, "migration.defaultBorrowerType"),
      name: row.name.trim(),
      primaryId: `${ruleText(c, "migration.placeholderIdPrefix")}${row.sn}`,
      phone: row.phone.startsWith("0") || row.phone.startsWith("+") ? row.phone : `0${row.phone}`,
      email: "",
      address: "",
      monthlyIncome: 0,
      monthlyObligations: 0,
      kycStatus: "PENDING",
      status: "ACTIVE",
      documents: [],
      accountOfficerId: officer?.id,
      createdAt: ctx.now,
      createdBy: ctx.actor.name,
    } satisfies Borrower;
    ctx.db.borrowers.unshift(borrower);
    exceptions.push("Borrower registration number / primary ID, address and KYC documents were not in the register — placeholder ID assigned; complete KYC.");
    audit(ctx, { action: "BORROWER_MIGRATED", entityType: "Borrower", entityId: borrower.id, entityLabel: borrower.ref, summary: `Borrower ${borrower.name} created from ${opts.source} row ${row.sn}` });
  }

  const year = dates.loanDate.slice(0, 4);
  const migration: LoanMigration = {
    source: opts.source,
    sourceRow: row.sn,
    cutoverDate: opts.cutoverDate,
    sourceStatus: row.status,
    sourcePrincipalBalance: row.principalBalance,
    sourceLoanBalance: row.loanBalance,
    sourceInterestAmount: row.interestAmount,
    sourceInstalment: row.instalment,
    sourceMaturityDate: dates.maturityDate,
    sourceLoanDate: row.loanDateRaw,
    openingInterestReceivable: Math.max(0, openingReceivable),
    instalmentsPaid: paid,
    ...(row.accountOfficer.trim() ? { accountOfficerName: row.accountOfficer.trim() } : {}),
    exceptions,
    importedBy: ctx.actor.name,
    importedAt: ctx.now,
  };
  const loan: Loan = {
    id: newId(ctx.db, "ln"),
    ref: `${c.settings.loanRefPrefix}${year}-${String(nextSeq(ctx.db, `loanRef:${year}`)).padStart(5, "0")}`,
    borrowerId: borrower.id,
    productId: product.id,
    productCode: product.code,
    productName: product.name,
    terms: { currency: product.currency, frequency: product.frequency, interestMethod: product.interestMethod, annualRate, gracePeriodDays: product.gracePeriodDays, fees: [], penalty: { ...product.penalty }, waterfall: [...product.waterfall] },
    requestedAmount: row.amount,
    approvedAmount: row.amount,
    tenure: n,
    purpose: ruleText(c, "migration.defaultLoanPurpose"),
    status: "ACTIVE",
    collateral: [],
    documents: [],
    disbursement: { date: dates.loanDate, channel: ruleText(c, "migration.disbursementChannel"), accountRef: "", reference: `${opts.source} #${row.sn}`, gross: row.amount, fees: 0, net: row.amount - row.securityDeposit, by: ctx.actor.name, at: ctx.now },
    schedules: [
      { version: 1, createdAt: ctx.now, reason: "Original contract (migrated, reference only)", startDate: dates.loanDate, principal: row.amount, annualRate, tenure: n, installments: contractual },
      { version: 2, createdAt: ctx.now, reason: `Migration opening position at ${opts.cutoverDate}`, startDate: opts.cutoverDate, principal: row.principalBalance, annualRate, tenure: remaining.length, installments: opening },
    ],
    repayments: [],
    collections: [],
    promises: [],
    createdAt: ctx.now,
    createdBy: ctx.actor.name,
    createdById: ctx.actor.id,
    accountOfficerId: officer?.id ?? borrower.accountOfficerId,
    securityDeposit: row.securityDeposit > 0 ? { amount: row.securityDeposit, status: "HELD", heldSince: dates.loanDate } : undefined,
    migration,
  };
  ctx.db.loans.unshift(loan);
  postOpeningBalanceJournal(ctx, loan, opts.cutoverDate, row.principalBalance, row.securityDeposit, `${opts.source} #${row.sn}`);
  audit(ctx, {
    action: "LOAN_MIGRATED",
    entityType: "Loan",
    entityId: loan.id,
    entityLabel: loan.ref,
    summary: `Migrated ${row.name} from ${opts.source} row ${row.sn}: principal balance ${formatMoney(c, row.principalBalance)}, loan balance ${formatMoney(c, row.loanBalance)} at ${opts.cutoverDate}; ${exceptions.length} exception(s)`,
  });
  return { message: `${row.name} migrated as ${loan.ref} (${exceptions.length} exception(s)).`, id: loan.id };
}

export type LegacyInvestmentRow = { sn: string; name: string; investorType: string; amount: Minor; effectiveRaw: string; tenorRaw: string; annualRatePercent: number; maturityRaw: string; monthlyInterest: Minor; accountOfficer: string };

export function importLegacyInvestment(ctx: Ctx, row: LegacyInvestmentRow, opts: { source: string; payoutFrequency: string }): CommandResult {
  guard(ctx, "migration.import", "MIGRATION_IMPORT", "Investment", row.sn, row.name);
  const c = ctx.db.config;
  const tenor = parseTenor(c, row.tenorRaw);
  const dates = resolveLegacyDates(row.effectiveRaw, row.maturityRaw, tenor.months);
  const officer = ctx.db.users.find((u) => (u.alias ?? "").toLowerCase() === row.accountOfficer.trim().toLowerCase());
  let investor = ctx.db.investors.find((i) => i.name.toLowerCase() === row.name.trim().toLowerCase());
  if (!investor) {
    investor = { id: newId(ctx.db, "inv"), ref: `${ruleText(c, "investments.investorRefPrefix")}${String(nextSeq(ctx.db, "investorRef")).padStart(5, "0")}`, type: row.investorType, name: row.name.trim(), accountOfficerId: officer?.id, status: "ACTIVE", createdAt: ctx.now, createdBy: ctx.actor.name };
    ctx.db.investors.unshift(investor);
  }
  const monthlyInterest = investmentMonthlyInterest(c, row.amount, row.annualRatePercent);
  const notes = [...dates.notes, ...(tenor.note ? [tenor.note] : [])];
  if (monthlyInterest !== row.monthlyInterest) notes.push(`Register monthly interest ${formatMoney(c, row.monthlyInterest)} differs from computed ${formatMoney(c, monthlyInterest)}.`);
  if (!officer && row.accountOfficer.trim()) notes.push(`Account officer "${row.accountOfficer}" does not match any user; kept as text until a user with that alias exists.`);
  const inv: Investment = {
    id: newId(ctx.db, "ivt"),
    ref: `${ruleText(c, "investments.refPrefix")}${dates.loanDate.slice(0, 4)}-${String(nextSeq(ctx.db, "investmentRef")).padStart(5, "0")}`,
    investorId: investor.id,
    amount: row.amount,
    effectiveDate: dates.loanDate,
    tenor: { value: tenor.value, unit: tenor.unit },
    tenorMonths: tenor.months,
    annualRate: row.annualRatePercent,
    maturityDate: dates.maturityDate,
    payoutFrequency: opts.payoutFrequency,
    monthlyInterest,
    payouts: buildPayouts(c, row.amount, dates.loanDate, tenor.months, monthlyInterest, opts.payoutFrequency),
    status: "ACTIVE",
    accountOfficerId: officer?.id,
    createdAt: ctx.now,
    createdBy: ctx.actor.name,
    approvedAt: ctx.now,
    notes: notes.join(" "),
    migration: { source: opts.source, sourceRow: row.sn, importedAt: ctx.now, ...(row.accountOfficer.trim() ? { accountOfficerName: row.accountOfficer.trim() } : {}) },
  };
  ctx.db.investments.unshift(inv);
  audit(ctx, { action: "INVESTMENT_MIGRATED", entityType: "Investment", entityId: inv.id, entityLabel: inv.ref, summary: `Migrated ${row.name} ${formatMoney(c, row.amount)} at ${row.annualRatePercent}% from ${opts.source} row ${row.sn}${notes.length ? ` (${notes.length} note(s))` : ""}` });
  return { message: `${row.name} migrated as ${inv.ref}.`, id: inv.id };
}

/** Marks scheduled payouts due on or before `asOf` as paid (opening position for migrated investments). */
export function markPayoutsPaidThrough(ctx: Ctx, investmentId: string, asOf: IsoDate, referencePrefix: string): CommandResult {
  const inv = getInvestment(ctx.db, investmentId);
  guard(ctx, "migration.import", "MIGRATION_IMPORT", "Investment", inv.id, inv.ref);
  let count = 0;
  for (const p of inv.payouts) {
    if (p.paidAt || p.dueDate > asOf || p.principal > 0) continue;
    p.paidAt = p.dueDate;
    p.reference = `${referencePrefix}-${inv.ref}-${p.no}`;
    p.paidBy = ctx.actor.name;
    p.withholdingTax = 0;
    count++;
  }
  audit(ctx, { action: "INVESTMENT_MIGRATED_PAYOUTS", entityType: "Investment", entityId: inv.id, entityLabel: inv.ref, summary: `${count} interest payout(s) due through ${asOf} recorded as paid (migration opening position)` });
  return { message: `${count} payout(s) marked paid.` };
}

export const investorDisplayName = (db: Db, id: string) => db.investors.find((i) => i.id === id)?.name ?? "";

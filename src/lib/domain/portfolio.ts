import { agingBucketFor, isServicing, positionOf } from "./commands";
import type { Db, Loan, Minor } from "./types";

export type BucketSummary = { code: string; label: string; tone: string; count: number; principal: Minor; overdue: Minor };

export type PortfolioSummary = {
  totalDisbursed: Minor;
  disbursedCount: number;
  outstandingPrincipal: Minor;
  overdue: Minor;
  /** Principal of loans with any DPD (Portfolio at Risk). */
  parPrincipal: Minor;
  interestCollected: Minor;
  feesCollected: Minor;
  penaltiesCollected: Minor;
  principalCollected: Minor;
  upfrontFees: Minor;
  writtenOff: Minor;
  countsByStatus: Record<string, number>;
  buckets: BucketSummary[];
  monthly: { month: string; disbursed: Minor; collected: Minor }[];
};

/** Portfolio & delinquency summary (PRD 8.1.2), computed from the same ledger as each loan. */
export function portfolioSummary(db: Db): PortfolioSummary {
  const countsByStatus: Record<string, number> = {};
  const buckets: BucketSummary[] = db.config.agingBuckets.map((b) => ({ code: b.code, label: b.label, tone: b.tone, count: 0, principal: 0, overdue: 0 }));
  const months = new Map<string, { disbursed: Minor; collected: Minor }>();
  const month = (d: string) => {
    const k = d.slice(0, 7);
    if (!months.has(k)) months.set(k, { disbursed: 0, collected: 0 });
    return months.get(k)!;
  };
  let totalDisbursed = 0,
    disbursedCount = 0,
    outstandingPrincipal = 0,
    overdue = 0,
    parPrincipal = 0,
    interestCollected = 0,
    feesCollected = 0,
    penaltiesCollected = 0,
    principalCollected = 0,
    upfrontFees = 0,
    writtenOff = 0;

  for (const loan of db.loans) {
    countsByStatus[loan.status] = (countsByStatus[loan.status] ?? 0) + 1;
    if (loan.disbursement) {
      totalDisbursed += loan.disbursement.gross;
      upfrontFees += loan.disbursement.fees;
      disbursedCount += 1;
      month(loan.disbursement.date).disbursed += loan.disbursement.gross;
    }
    for (const r of loan.repayments.filter((x) => x.status === "POSTED")) {
      interestCollected += r.allocation.interest;
      feesCollected += r.allocation.fee;
      penaltiesCollected += r.allocation.penalty;
      principalCollected += r.allocation.principal;
      month(r.date).collected += r.amount;
    }
    if (loan.writeOff) writtenOff += loan.writeOff.principal;
    if (!isServicing(loan)) continue;
    const pos = positionOf(db, loan);
    if (!pos) continue;
    outstandingPrincipal += pos.principalOutstanding;
    overdue += pos.overdueAmount;
    if (pos.maxDpd > 0) parPrincipal += pos.principalOutstanding;
    const bucket = agingBucketFor(db.config, pos.maxDpd);
    const b = buckets.find((x) => x.code === bucket?.code);
    if (b) {
      b.count += 1;
      b.principal += pos.principalOutstanding;
      b.overdue += pos.overdueAmount;
    }
  }

  const monthly = [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([m, v]) => ({ month: m, ...v }));
  return {
    totalDisbursed,
    disbursedCount,
    outstandingPrincipal,
    overdue,
    parPrincipal,
    interestCollected,
    feesCollected,
    penaltiesCollected,
    principalCollected,
    upfrontFees,
    writtenOff,
    countsByStatus,
    buckets,
    monthly,
  };
}

export type StatementLine = { date: string; description: string; debit: Minor; credit: Minor; balance: Minor; kind: string; reference?: string; reversed?: boolean };

/** Chronological loan statement with running balance (PRD 8.1.1). */
export function loanStatement(db: Db, loan: Loan, from?: string, to?: string): StatementLine[] {
  const lines: Omit<StatementLine, "balance">[] = [];
  if (loan.migration) {
    // Migrated loans start from the opening position taken over at cut-over.
    const m = loan.migration;
    lines.push({ date: m.cutoverDate, description: `Opening balance (migrated from ${m.source}, row ${m.sourceRow})`, debit: m.sourceLoanBalance, credit: 0, kind: "DISBURSEMENT" });
    const opening = loan.schedules.find((s) => s.version === 2);
    for (const i of opening?.installments ?? []) {
      if (i.no === 0 || i.dueDate <= m.cutoverDate || i.dueDate > db.config.settings.businessDate) continue;
      if (i.interest > 0) lines.push({ date: i.dueDate, description: `Interest due — installment #${i.no}`, debit: i.interest, credit: 0, kind: "INTEREST" });
      if (i.penaltyAssessedOn && i.penalty > 0) lines.push({ date: i.penaltyAssessedOn, description: `Late penalty — installment #${i.no}`, debit: i.penalty, credit: 0, kind: "PENALTY" });
    }
  } else if (loan.disbursement) {
    lines.push({ date: loan.disbursement.date, description: `Disbursement (${loan.disbursement.reference})`, debit: loan.disbursement.gross, credit: 0, kind: "DISBURSEMENT", reference: loan.disbursement.reference });
  }
  const payoff = loan.repayments.find((r) => r.kind === "PAYOFF" && r.status === "POSTED");
  const cutoff = payoff && payoff.date < db.config.settings.businessDate ? payoff.date : db.config.settings.businessDate;
  for (const s of loan.schedules.filter((x) => x.version > 0 && !loan.migration)) {
    const next = loan.schedules.find((x) => x.version === s.version + 1);
    for (const i of s.installments) {
      if (i.dueDate > cutoff) continue;
      if (next && i.dueDate > next.startDate) continue;
      if (i.interest > 0) lines.push({ date: i.dueDate, description: `Interest due — installment #${i.no}${s.version > 1 ? ` (schedule v${s.version})` : ""}`, debit: i.interest, credit: 0, kind: "INTEREST" });
      if (i.fee > 0) lines.push({ date: i.dueDate, description: `Fee due — installment #${i.no}`, debit: i.fee, credit: 0, kind: "FEE" });
      if (i.penaltyAssessedOn && i.penalty > 0) lines.push({ date: i.penaltyAssessedOn, description: `Late penalty — installment #${i.no}`, debit: i.penalty, credit: 0, kind: "PENALTY" });
      if (i.penaltyWaived > 0) lines.push({ date: i.penaltyAssessedOn ?? i.dueDate, description: `Penalty waiver — installment #${i.no}`, debit: 0, credit: i.penaltyWaived, kind: "WAIVER" });
    }
  }
  for (const r of loan.repayments) {
    lines.push({ date: r.date, description: `${r.kind === "PAYOFF" ? "Payoff settlement" : "Repayment"} (${r.reference})`, debit: 0, credit: r.amount, kind: "REPAYMENT", reference: r.reference, reversed: r.status === "REVERSED" });
    if (r.status === "REVERSED" && r.reversal) {
      lines.push({ date: r.reversal.at.slice(0, 10), description: `Reversal of ${r.reference} — ${r.reversal.reason}`, debit: r.amount, credit: 0, kind: "REVERSAL", reference: r.reference });
    }
  }
  if (loan.writeOff) {
    const w = loan.writeOff;
    lines.push({ date: w.at.slice(0, 10), description: `Write-off — ${w.reason}`, debit: 0, credit: w.principal + w.interest + w.penalty, kind: "WRITE_OFF" });
  }
  const order: Record<string, number> = { DISBURSEMENT: 0, INTEREST: 1, FEE: 2, PENALTY: 3, WAIVER: 4, REPAYMENT: 5, REVERSAL: 6, WRITE_OFF: 7 };
  lines.sort((a, b) => (a.date === b.date ? order[a.kind] - order[b.kind] : a.date.localeCompare(b.date)));
  let balance = 0;
  const out: StatementLine[] = [];
  for (const l of lines) {
    if (l.kind === "REPAYMENT" && !l.reversed && loan.repayments.find((r) => r.reference === l.reference)?.kind === "PAYOFF" && balance - l.credit < 0) {
      // Interest accrued from the last due date up to the settlement date is charged at payoff.
      const accrued = l.credit - balance;
      balance += accrued;
      if ((!from || l.date >= from) && (!to || l.date <= to)) out.push({ date: l.date, description: "Interest accrued to settlement date", debit: accrued, credit: 0, kind: "INTEREST", balance });
    }
    balance += l.debit - l.credit;
    if ((from && l.date < from) || (to && l.date > to)) continue;
    out.push({ ...l, balance });
  }
  return out;
}

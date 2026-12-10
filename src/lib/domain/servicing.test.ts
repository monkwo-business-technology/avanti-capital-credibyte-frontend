/**
 * Servicing, ledger, delinquency, collections and reporting (PRD Modules 5–8, §3.2, §3.5) through the commands.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fixtureEmptyDb, fixtureDb } from "../mock/testing-fixtures";
import * as cmd from "./commands";
import { journalBalances } from "./journal";
import { payoffQuote } from "./ledger";
import { loanStatement, portfolioSummary } from "./portfolio";
import * as tr from "./treasury";
import type { Db, Loan } from "./types";

const N = (major: number) => major * 100;

function as(db: Db, userId: string) {
  const actor = db.users.find((u) => u.id === userId)!;
  return { db, actor, now: `${db.config.settings.businessDate}T10:00:00.000Z`, blocked: [] } as cmd.Ctx;
}

function setDate(db: Db, date: string) {
  db.config.settings.businessDate = date;
}

function verifiedBorrower(db: Db, primaryId = "ID-998877") {
  const id = cmd.createBorrower(as(db, "u_lo"), {
    type: "INDIVIDUAL",
    name: `Borrower ${primaryId}`,
    primaryId,
    dateOfBirth: "1990-01-01",
    phone: "+2348000000000",
    email: "b@example.com",
    address: "Lagos",
    monthlyIncome: N(500_000),
    monthlyObligations: 0,
  }).id!;
  for (const t of cmd.requiredDocuments(db.config, "INDIVIDUAL")) cmd.uploadBorrowerDocument(as(db, "u_lo"), id, { typeCode: t, fileName: `${t}.pdf`, size: 1 });
  for (const d of db.borrowers.find((b) => b.id === id)!.documents) cmd.setDocumentStatus(as(db, "u_lo2"), id, d.id, "VERIFIED");
  return id;
}

/** An approved (not yet disbursed) loan on the personal product (2% upfront fee, 3 grace days, 5% penalty). */
function approved(db: Db, amount: number, tenure = 6, borrowerId = verifiedBorrower(db)): Loan {
  const id = cmd.createApplication(as(db, "u_lo"), { borrowerId, productId: "prd_pers", amount: N(amount), tenure, purpose: "PERSONAL" }, true).id!;
  cmd.startReview(as(db, "u_ca"), id);
  cmd.decideApplication(as(db, "u_ca"), id, { outcome: "APPROVED" });
  const loan = db.loans.find((l) => l.id === id)!;
  assert.equal(loan.status, "APPROVED");
  return loan;
}

/** Primary IDs with passing (configured) bureau responses, one per borrower. */
const passingIds = ["ID-998877", "ID-100205", "ID-100201", "ID-100203", "ID-100208", "ID-100209", "ID-100210"];

function active(db: Db, amount: number, date: string, tenure = 6, borrowerId?: string): Loan {
  setDate(db, date);
  const loan = approved(db, amount, tenure, borrowerId ?? verifiedBorrower(db, passingIds[db.borrowers.length]));
  cmd.disburse(as(db, "u_ops"), loan.id, { date, channel: "BANK_TRANSFER", accountRef: "0123456789", reference: `TXN-${loan.ref}` });
  return loan;
}

const disableWorkflow = (db: Db, action: string) => (db.config.workflows.find((w) => w.action === action)!.enabled = false);
const balanced = (loan: Loan) => (loan.journal ?? []).every((j) => j.lines.reduce((a, l) => a + l.debit - l.credit, 0) === 0);

describe("Module 5 — disbursement", () => {
  it("records the disbursement with reference, audit and a balanced ledger entry", () => {
    const db = fixtureEmptyDb("2026-12-10");
    const loan = approved(db, 100_000);
    cmd.disburse(as(db, "u_ops"), loan.id, { date: "2026-12-10", channel: "BANK_TRANSFER", accountRef: "0123", reference: "TXN-1001" });
    assert.equal(loan.status, "ACTIVE");
    assert.deepEqual([loan.disbursement!.gross, loan.disbursement!.fees, loan.disbursement!.net], [N(100_000), N(2_000), N(98_000)]);
    assert.equal(loan.disbursement!.reference, "TXN-1001");
    assert.ok(db.audit.some((a) => a.action === "LOAN_DISBURSED" && a.entityId === loan.id && a.actorId === "u_ops" && a.summary.includes("TXN-1001")));
    const entry = loan.journal!.find((j) => j.type === "DISBURSEMENT")!;
    assert.equal(entry.reference, "TXN-1001");
    assert.deepEqual(entry.lines, [
      { account: "1200", debit: N(100_000), credit: 0 },
      { account: "1100", debit: 0, credit: N(98_000) },
      { account: "4100", debit: 0, credit: N(2_000) },
    ]);
  });

  it("refuses an unconfigured disbursement channel", () => {
    const db = fixtureEmptyDb("2026-12-10");
    const loan = approved(db, 100_000);
    assert.throws(() => cmd.disburse(as(db, "u_ops"), loan.id, { date: "2026-12-10", channel: "CARRIER_PIGEON", accountRef: "1", reference: "TXN-2" }), /disbursement channel/);
    assert.equal(loan.status, "APPROVED");
  });

  it("blocks disbursement while KYC, collateral or approval conditions are not satisfied", () => {
    const db = fixtureEmptyDb("2026-12-10");
    const kycLoan = approved(db, 100_000);
    const borrower = db.borrowers.find((b) => b.id === kycLoan.borrowerId)!;
    cmd.setDocumentStatus(as(db, "u_lo2"), borrower.id, borrower.documents[0].id, "EXPIRED");
    assert.throws(() => cmd.disburse(as(db, "u_ops"), kycLoan.id, { date: "2026-12-10", channel: "BANK_TRANSFER", accountRef: "1", reference: "TXN-3" }), /Borrower KYC verified/);

    const conditional = approved(db, 100_000, 6, verifiedBorrower(db, "ID-100201"));
    (conditional as Loan & { conditions?: { id: string; text: string; satisfied: boolean }[] }).conditions = [{ id: "c1", text: "Insurance certificate on file", satisfied: false }];
    assert.throws(() => cmd.disburse(as(db, "u_ops"), conditional.id, { date: "2026-12-10", channel: "BANK_TRANSFER", accountRef: "1", reference: "TXN-4" }), /Approval conditions satisfied/);
    assert.equal(conditional.status, "APPROVED");

    const secured = approved(db, 300_000, 6, verifiedBorrower(db, "ID-100202"));
    const readiness = cmd.disbursementReadiness(db, secured);
    assert.equal(readiness.find((c) => c.label === "Collateral requirement")!.ok, false);
  });
});

describe("Module 6 — repayments, reversal and payoff", () => {
  it("refuses an unconfigured payment method", () => {
    const db = fixtureEmptyDb("2026-06-01");
    const loan = active(db, 100_000, "2026-06-01");
    assert.throws(() => cmd.postRepayment(as(db, "u_ops"), loan.id, { date: "2026-06-01", amount: N(1_000), method: "BARTER", reference: "P-1" }), /payment method/);
  });

  it("allocates an over-target payment to advance principal, then to an advance credit", () => {
    const db = fixtureEmptyDb("2026-06-01");
    const loan = active(db, 100_000, "2026-06-01", 4);
    setDate(db, "2026-07-01");
    const first = cmd.activeSchedule(loan)!.installments.find((i) => i.no === 1)!;
    const due = first.principal + first.interest + first.fee;
    cmd.postRepayment(as(db, "u_ops"), loan.id, { date: "2026-07-01", amount: due + N(1_000), method: "BANK_TRANSFER", reference: "OVER-1" });
    const r = loan.repayments.at(-1)!;
    assert.equal(r.allocation.principal, first.principal + N(1_000));
    assert.equal(r.allocation.advance, 0);
    assert.equal(cmd.positionOf(db, loan)!.installments[1].principalPaid, N(1_000));
    const pos = cmd.positionOf(db, loan)!;
    const everything = pos.principalOutstanding + pos.interestOutstanding + pos.feeOutstanding;
    cmd.postRepayment(as(db, "u_ops"), loan.id, { date: "2026-07-01", amount: everything + N(500), method: "BANK_TRANSFER", reference: "OVER-2" });
    assert.ok(loan.repayments.at(-1)!.allocation.advance >= N(500));
    assert.ok(journalBalances(loan)["2100"] < 0, "advance credit is a liability (credit balance)");
    assert.ok(balanced(loan));
  });

  it("Scenario: reverse a posted repayment and restore balances (through the command)", () => {
    const db = fixtureEmptyDb("2026-06-01");
    const loan = active(db, 100_000, "2026-06-01", 4);
    setDate(db, "2026-07-01");
    const due = cmd.positionOf(db, loan)!.installments[0].totalDue;
    cmd.postRepayment(as(db, "u_ops"), loan.id, { date: "2026-07-01", amount: due, method: "BANK_TRANSFER", reference: "PAY-502" });
    assert.equal(cmd.positionOf(db, loan)!.installments[0].status, "PAID");
    const pay = loan.repayments.find((r) => r.reference === "PAY-502")!;
    assert.throws(() => cmd.reverseRepayment(as(db, "u_ops"), loan.id, pay.id, ""), /reversal reason/);
    assert.equal(pay.status, "POSTED");

    cmd.reverseRepayment(as(db, "u_ops"), loan.id, pay.id, "Returned check / bounce");
    assert.equal(pay.status, "REVERSED");
    assert.equal(pay.reversal!.reason, "Returned check / bounce");
    const inst = cmd.positionOf(db, loan)!.installments[0];
    assert.equal(inst.status, "PENDING");
    assert.equal(inst.outstanding, due);
    assert.ok(db.audit.some((a) => a.action === "REPAYMENT_REVERSED" && a.entityId === loan.id && a.reason === "Returned check / bounce"));
    const reversal = loan.journal!.find((j) => j.type === "REPAYMENT_REVERSAL" && j.reference === "PAY-502")!;
    const original = loan.journal!.find((j) => j.type === "REPAYMENT" && j.reference === "PAY-502")!;
    assert.deepEqual(reversal.lines, original.lines.map((l) => ({ account: l.account, debit: l.credit, credit: l.debit })));
    assert.ok(balanced(loan));
  });

  it("reversing a payoff re-opens the loan, clears the closure date and audits the status change", () => {
    const db = fixtureEmptyDb("2026-06-01");
    const loan = active(db, 100_000, "2026-06-01", 4);
    setDate(db, "2026-06-20");
    const quote = payoffQuote(cmd.activeSchedule(loan)!, cmd.positionOf(db, loan)!.installments, "2026-06-20", db.config.settings.roundingMode);
    cmd.postRepayment(as(db, "u_ops"), loan.id, { date: "2026-06-20", amount: quote.total, method: "BANK_TRANSFER", reference: "PAY-900", kind: "PAYOFF" });
    assert.equal(loan.status, "CLOSED");
    assert.ok(loan.closedAt);
    const pay = loan.repayments.find((r) => r.reference === "PAY-900")!;
    cmd.reverseRepayment(as(db, "u_ops"), loan.id, pay.id, "Payoff funds recalled");
    assert.equal(loan.status, "ACTIVE");
    assert.equal(loan.closedAt, undefined);
    assert.ok(db.audit.some((a) => a.action === "LOAN_STATUS_CHANGED" && a.entityId === loan.id && a.changes?.[0]?.before === "CLOSED" && a.changes?.[0]?.after === "ACTIVE"));
  });

  it("payoff quote = principal + due/accrued interest + fees + penalties; an under-quote payoff is refused", () => {
    const db = fixtureEmptyDb("2026-06-01");
    const loan = active(db, 100_000, "2026-06-01", 6);
    setDate(db, "2026-07-15");
    const pos = cmd.positionOf(db, loan)!;
    const quote = payoffQuote(cmd.activeSchedule(loan)!, pos.installments, "2026-07-15", db.config.settings.roundingMode);
    assert.equal(quote.principal, pos.principalOutstanding);
    assert.ok(quote.interest > pos.installments[0].interest, "due interest of #1 plus interest accrued in the current period");
    assert.equal(quote.total, quote.principal + quote.interest + quote.fees + quote.penalties);
    assert.throws(() => cmd.postRepayment(as(db, "u_ops"), loan.id, { date: "2026-07-15", amount: quote.total - 1, method: "BANK_TRANSFER", reference: "PAY-UNDER", kind: "PAYOFF" }), /settlement quote/);
    cmd.postRepayment(as(db, "u_ops"), loan.id, { date: "2026-07-15", amount: quote.total, method: "BANK_TRANSFER", reference: "PAY-901", kind: "PAYOFF" });
    const after = cmd.positionOf(db, loan)!;
    assert.equal(after.principalOutstanding, 0);
    assert.equal(after.interestOutstanding, 0);
    assert.equal(loan.status, "CLOSED");
  });
});

describe("Module 7 — delinquency, arrears, collections, write-off", () => {
  it("Scenario: overdue installment past the grace period — Overdue, 4 DPD, Delinquent, 5% penalty; In Arrears inside grace; cures to Active", () => {
    const db = fixtureEmptyDb("2026-10-01");
    const loan = active(db, 100_000, "2026-10-01", 6);
    const inst = cmd.activeSchedule(loan)!.installments.find((i) => i.no === 1)!;
    assert.equal(inst.dueDate, "2026-11-01");
    setDate(db, "2026-11-03");
    cmd.evaluateDelinquency(as(db, "u_ops"));
    assert.equal(loan.status, "IN_ARREARS", "past due but inside the 3-day grace period");
    setDate(db, "2026-11-05");
    cmd.evaluateDelinquency(as(db, "u_ops"));
    const pos = cmd.positionOf(db, loan)!;
    assert.equal(pos.installments[0].status, "OVERDUE");
    assert.equal(pos.installments[0].dpd, 4);
    assert.equal(loan.status, "DELINQUENT");
    const due = inst.principal + inst.interest + inst.fee;
    assert.equal(inst.penalty, Math.round(due * 0.05));
    assert.ok(loan.journal!.some((j) => j.type === "PENALTY_ASSESSED"));
    cmd.postRepayment(as(db, "u_ops"), loan.id, { date: "2026-11-05", amount: pos.overdueAmount, method: "BANK_TRANSFER", reference: "CURE-1" });
    const cured = cmd.positionOf(db, loan)!;
    assert.equal(cured.overdueAmount, 0);
    assert.equal(cured.maxDpd, 0);
    assert.equal(loan.status, "ACTIVE");
  });

  it("the delinquency threshold is configurable: below it an overdue loan stays In Arrears", () => {
    const db = fixtureEmptyDb("2026-10-01");
    db.config.rules.find((r) => r.key === "loans.delinquency.minDpd")!.value = 10;
    const loan = active(db, 100_000, "2026-10-01", 6);
    setDate(db, "2026-11-05");
    cmd.evaluateDelinquency(as(db, "u_ops"));
    assert.equal(loan.status, "IN_ARREARS");
    setDate(db, "2026-11-12");
    cmd.evaluateDelinquency(as(db, "u_ops"));
    assert.equal(loan.status, "DELINQUENT");
  });

  it("classifies DPD into the configured aging buckets and validates bucket edits", () => {
    const db = fixtureEmptyDb("2026-10-01");
    assert.equal(cmd.agingBucketFor(db.config, 0)?.code, "CURRENT");
    assert.equal(cmd.agingBucketFor(db.config, 15)?.code, "DPD_1_30");
    assert.equal(cmd.agingBucketFor(db.config, 61)?.code, "DPD_61_90");
    assert.equal(cmd.agingBucketFor(db.config, 400)?.code, "DPD_90_PLUS");
    const admin = as(db, "u_admin");
    assert.throws(() => cmd.saveAgingBuckets(admin, [{ code: "A", label: "A", minDpd: 0, maxDpd: 10, tone: "info" }, { code: "B", label: "B", minDpd: 12, maxDpd: null, tone: "danger" }]), /contiguous/);
    assert.throws(() => cmd.saveAgingBuckets(admin, [{ code: "A", label: "A", minDpd: 1, maxDpd: null, tone: "info" }]), /start at 0/);
    assert.throws(() => cmd.saveAgingBuckets(admin, [{ code: "A", label: "A", minDpd: 0, maxDpd: 30, tone: "info" }]), /open-ended/);
  });

  it("Scenario: collection log with officer and timestamp; Promise-to-Pay Open → Kept on payment, Open → Broken after the date", () => {
    const db = fixtureEmptyDb("2026-10-01");
    const loan = active(db, 100_000, "2026-10-01", 6);
    setDate(db, "2026-11-10");
    cmd.evaluateDelinquency(as(db, "u_ops"));
    assert.equal(loan.status, "DELINQUENT");
    const col = as(db, "u_col");
    cmd.logCollectionActivity(col, loan.id, { channel: "CALL", notes: "Borrower promised to pay by month end." });
    assert.equal(loan.collections[0].by, col.actor.name);
    assert.equal(loan.collections[0].at, col.now);
    assert.equal(loan.collections[0].channel, "CALL");
    assert.ok(db.audit.some((a) => a.action === "COLLECTION_ACTIVITY" && a.actorId === "u_col" && a.entityId === loan.id));
    const overdue = cmd.positionOf(db, loan)!.overdueAmount;
    cmd.recordPromise(col, loan.id, { amount: overdue, promiseDate: "2026-11-20" });
    assert.equal(loan.promises[0].status, "OPEN");
    cmd.postRepayment(as(db, "u_ops"), loan.id, { date: "2026-11-15", amount: overdue, method: "BANK_TRANSFER", reference: "PTP-1" });
    assert.equal(loan.promises[0].status, "KEPT", "updated on posting, not only at the delinquency run");
    assert.ok(db.audit.some((a) => a.action === "PTP_KEPT" && a.entityId === loan.id));

    setDate(db, "2026-11-16");
    cmd.recordPromise(as(db, "u_col"), loan.id, { amount: N(5_000), promiseDate: "2026-11-25" });
    setDate(db, "2026-11-26");
    cmd.evaluateDelinquency(as(db, "u_ops"));
    assert.equal(loan.promises[0].status, "BROKEN");
  });

  it("escalates a loan to a configured level with a mandatory reason", () => {
    const db = fixtureEmptyDb("2026-10-01");
    const loan = active(db, 100_000, "2026-10-01", 6);
    setDate(db, "2026-11-10");
    cmd.evaluateDelinquency(as(db, "u_ops"));
    assert.throws(() => cmd.escalateLoan(as(db, "u_col"), loan.id, { level: "NOPE", reason: "Unresponsive borrower" }), /escalation level/);
    assert.throws(() => cmd.escalateLoan(as(db, "u_col"), loan.id, { level: "RECOVERY", reason: "" }), /escalation reason/);
    cmd.escalateLoan(as(db, "u_col"), loan.id, { level: "RECOVERY", reason: "Unresponsive after three calls" });
    assert.equal(loan.escalations![0].level, "RECOVERY");
    assert.ok(db.audit.some((a) => a.action === "LOAN_ESCALATED" && a.entityId === loan.id && a.reason === "Unresponsive after three calls"));
    assert.throws(() => cmd.escalateLoan(as(db, "u_aud"), loan.id, { level: "RECOVERY", reason: "No permission" }), /collections.manage/);
  });

  it("Scenario: write off a delinquent loan — status, amount and reason in the ledger and audit log", () => {
    const db = fixtureEmptyDb("2026-06-01");
    disableWorkflow(db, "WRITE_OFF");
    const loan = active(db, 50_000, "2026-06-01", 6);
    setDate(db, "2026-08-15");
    cmd.evaluateDelinquency(as(db, "u_ops"));
    assert.equal(loan.status, "DELINQUENT");
    const pos = cmd.positionOf(db, loan)!;
    cmd.writeOffLoan(as(db, "u_ops"), loan.id, "UNCOLLECTIBLE_180", "");
    assert.equal(loan.status, "WRITTEN_OFF");
    assert.equal(loan.writeOff!.principal, pos.principalOutstanding);
    assert.ok(db.audit.some((a) => a.action === "LOAN_WRITTEN_OFF" && a.entityId === loan.id && a.reason?.includes("Uncollectible after 180 DPD") && a.changes?.[0]?.before === "DELINQUENT"));
    const entry = loan.journal!.find((j) => j.type === "WRITE_OFF")!;
    assert.match(entry.memo, /Uncollectible after 180 DPD/);
    assert.equal(entry.lines.find((l) => l.account === "5100")!.debit, pos.principalOutstanding + pos.penaltyOutstanding);
    const balances = journalBalances(loan);
    assert.equal(balances["1200"] ?? 0, 0, "principal receivable cleared");
    assert.equal(balances["1220"] ?? 0, 0, "penalty receivable cleared");
    assert.ok(balanced(loan));
  });
});

describe("Module 8 — statements and portfolio", () => {
  it("Scenario: chronological loan statement with disbursement, scheduled installments, repayment and running balances", () => {
    const db = fixtureEmptyDb("2026-10-01");
    const loan = active(db, 100_000, "2026-10-01", 6);
    setDate(db, "2026-11-30");
    cmd.postRepayment(as(db, "u_ops"), loan.id, { date: "2026-11-01", amount: N(20_000), method: "BANK_TRANSFER", reference: "PAY-S1" });
    const lines = loanStatement(db, loan, "2026-10-01", "2026-11-30");
    assert.deepEqual(lines.map((l) => l.date), [...lines.map((l) => l.date)].sort());
    const disb = lines.find((l) => l.kind === "DISBURSEMENT")!;
    assert.deepEqual([disb.date, disb.debit, disb.balance], ["2026-10-01", N(100_000), N(100_000)]);
    const pay = lines.find((l) => l.kind === "REPAYMENT")!;
    assert.deepEqual([pay.date, pay.credit], ["2026-11-01", N(20_000)]);
    const scheduled = lines.find((l) => l.kind === "SCHEDULED")!;
    const inst = cmd.activeSchedule(loan)!.installments.find((i) => i.no === 1)!;
    assert.deepEqual([scheduled.date, scheduled.scheduled, scheduled.debit, scheduled.credit], ["2026-11-01", inst.principal + inst.interest + inst.fee, 0, 0]);
    let balance = 0;
    for (const l of lines) {
      if (l.kind !== "INTEREST" || l.description !== "Interest accrued to settlement date") balance += l.debit - l.credit;
      assert.equal(l.balance, balance, `running balance at ${l.description}`);
    }
  });

  it("Scenario: portfolio summary — 2 Active (100000, 200000) and 1 Delinquent (150000, 30000 overdue)", () => {
    const db = fixtureEmptyDb("2026-11-30");
    active(db, 100_000, "2026-11-30");
    active(db, 200_000, "2026-11-30");
    const late = active(db, 150_000, "2026-11-30");
    // Installment #1 of the third loan fell due a month ago with 30000 unpaid (25000 principal + 5000 interest).
    const s = cmd.activeSchedule(late)!;
    s.installments = s.installments.map((i) => (i.no === 1 ? { ...i, dueDate: "2026-10-30", principal: N(25_000), interest: N(5_000), fee: 0 } : i.no === 2 ? { ...i, principal: i.principal + (s.installments[0].principal - N(25_000)) } : i));
    cmd.refreshLoan(as(db, "u_ops"), late);
    const summary = portfolioSummary(db);
    assert.equal(summary.outstandingPrincipal, N(450_000));
    assert.equal(summary.overdue, N(30_000));
    assert.equal(summary.countsByStatus.ACTIVE, 2);
    assert.equal(summary.countsByStatus.DELINQUENT, 1);
    assert.equal(summary.totalDisbursed, N(450_000));
  });
});

describe("§3.2 precision — finance statements", () => {
  it("default 30/360 basis and configured rounding keep the November 2026 statements unchanged", () => {
    const db = fixtureDb();
    const is = tr.incomeStatement(db, "2026-11");
    assert.equal(is.grossRevenue, 1_108_000_000);
    assert.equal(is.investmentCost, 412_500_100);
    assert.equal(is.netIncomeAfterTax, 283_159_928);
    const fp = tr.financialPosition(db, "2026-11");
    assert.equal(fp.totalAssets, 25_821_232_300);
    assert.equal(fp.loansAndAdvances, 15_456_232_300);
  });

  it("the day-count basis is configurable (Actual/365 changes a 30-day month's flat interest)", () => {
    const db = fixtureDb();
    const base = tr.monthlyInterestRaw(db.config, N(1_000_000), 24, "2026-11");
    db.config.rules.find((r) => r.key === "finance.interest.dayCount")!.value = "ACTUAL_365";
    const actual = tr.monthlyInterestRaw(db.config, N(1_000_000), 24, "2026-11");
    assert.equal(base, N(20_000));
    assert.equal(Math.round(actual), Math.round((N(1_000_000) * 0.24 * 30) / 365));
  });

  it("every loan journal entry in the demo portfolio is balanced", () => {
    const db = fixtureDb("demo-scenarios");
    const posted = db.loans.filter((l) => l.journal?.length);
    assert.ok(posted.length > 0);
    for (const l of posted) assert.ok(balanced(l), l.ref);
  });
});

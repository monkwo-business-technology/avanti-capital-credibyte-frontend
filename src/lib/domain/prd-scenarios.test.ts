/**
 * Executable versions of the PRD Gherkin acceptance scenarios, run against the domain commands.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fixtureEmptyDb, fixtureDb } from "../mock/testing-fixtures";
import * as cmd from "./commands";
import { computePosition, payoffQuote } from "./ledger";
import { buildSchedule } from "./schedule";
import * as tr from "./treasury";
import type { Db, Schedule } from "./types";
import { instantiateSteps } from "./workflow";

const N = (major: number) => major * 100;

function freshDb(date = "2026-10-01"): Db {
  return fixtureEmptyDb(date);
}

function as(db: Db, userId: string) {
  const actor = db.users.find((u) => u.id === userId)!;
  return { db, actor, now: `${db.config.settings.businessDate}T10:00:00.000Z`, blocked: [] } as cmd.Ctx;
}

function verifiedBorrower(db: Db, primaryId = "ID-998877", income = 500_000) {
  const id = cmd.createBorrower(as(db, "u_lo"), {
    type: "INDIVIDUAL",
    name: "Test Borrower",
    primaryId,
    dateOfBirth: "1990-01-01",
    phone: "+234",
    email: "t@example.com",
    address: "Lagos",
    monthlyIncome: N(income),
    monthlyObligations: 0,
  }).id!;
  for (const t of cmd.requiredDocuments(db.config, "INDIVIDUAL")) cmd.uploadBorrowerDocument(as(db, "u_lo"), id, { typeCode: t, fileName: `${t}.pdf`, size: 1 });
  for (const d of db.borrowers.find((b) => b.id === id)!.documents) cmd.setDocumentStatus(as(db, "u_lo2"), id, d.id, "VERIFIED");
  return id;
}

function underReview(db: Db, amount: number, tenure = 6, borrowerId = verifiedBorrower(db)) {
  const id = cmd.createApplication(as(db, "u_lo"), { borrowerId, productId: "prd_pers", amount: N(amount), tenure, purpose: "PERSONAL" }, true).id!;
  cmd.startReview(as(db, "u_ca"), id);
  return id;
}

describe("Module 1 — RBAC, approval limits, maker-checker", () => {
  it("credit analyst approves within configured limit and the approval is audited", () => {
    const db = freshDb();
    const id = underReview(db, 300_000);
    cmd.decideApplication(as(db, "u_ca"), id, { outcome: "APPROVED" });
    const loan = db.loans.find((l) => l.id === id)!;
    assert.equal(loan.status, "APPROVED");
    assert.ok(db.audit.some((a) => a.action === "APPLICATION_APPROVED" && a.actorId === "u_ca" && a.entityId === id));
  });

  it("approval above the configured limit is rejected, status unchanged, blocked attempt audited", () => {
    const db = freshDb();
    const id = underReview(db, 750_000, 12);
    const ctx = as(db, "u_ca");
    assert.throws(() => cmd.decideApplication(ctx, id, { outcome: "APPROVED" }), /approval limit/);
    assert.equal(db.loans.find((l) => l.id === id)!.status, "UNDER_REVIEW");
    assert.equal(ctx.blocked[0]?.outcome, "BLOCKED");
  });

  it("maker-checker: waiver stays pending, distinct checker approves, initiator cannot self-approve", () => {
    const db = freshDb("2026-06-01");
    const id = underReview(db, 100_000, 4);
    cmd.decideApplication(as(db, "u_ca"), id, { outcome: "APPROVED" });
    cmd.disburse(as(db, "u_ops"), id, { date: "2026-06-01", channel: "BANK_TRANSFER", accountRef: "1", reference: "TXN-1" });
    db.config.settings.businessDate = "2026-07-20";
    cmd.evaluateDelinquency(as(db, "u_ops"));
    const loan = db.loans.find((l) => l.id === id)!;
    const penalty = cmd.positionOf(db, loan)!.penaltyOutstanding;
    assert.ok(penalty > 0);
    const res = cmd.requestPenaltyWaiver(as(db, "u_lo"), id, penalty, "Goodwill waiver");
    assert.equal(res.pending, true);
    assert.equal(cmd.positionOf(db, loan)!.penaltyOutstanding, penalty);
    const req = db.requests[0];
    assert.throws(() => cmd.decideRequest(as(db, "u_lo"), req.id, true), /approvals.decide|distinct/);
    cmd.decideRequest(as(db, "u_ops"), req.id, true);
    assert.equal(req.status, "APPROVED");
    assert.equal(cmd.positionOf(db, loan)!.penaltyOutstanding, 0);
    assert.equal(req.makerId, "u_lo");
    assert.equal(req.checkerId, "u_ops");
  });

  it("a maker holding checker permission still cannot approve their own request", () => {
    const db = freshDb();
    cmd.activateProduct(as(db, "u_admin"), "prd_agri");
    const req = db.requests[0];
    assert.throws(() => cmd.decideRequest(as(db, "u_admin"), req.id, true), /distinct/);
    assert.equal(req.status, "PENDING");
    cmd.decideRequest(as(db, "u_admin2"), req.id, true);
    assert.equal(db.products.find((p) => p.id === "prd_agri")!.status, "ACTIVE");
  });
});

describe("Module 2 — borrowers & KYC", () => {
  it("registers a borrower with KYC Pending and blocks duplicate primary IDs", () => {
    const db = freshDb();
    const input = { type: "INDIVIDUAL", name: "A", primaryId: "ID-998877", dateOfBirth: "1990-01-01", phone: "+234", email: "a@example.com", address: "Lagos", monthlyIncome: 1, monthlyObligations: 0 };
    cmd.createBorrower(as(db, "u_lo"), input);
    assert.equal(db.borrowers[0].status, "ACTIVE");
    assert.equal(db.borrowers[0].kycStatus, "PENDING");
    assert.match(db.borrowers[0].ref, /^BRW-/);
    assert.throws(() => cmd.createBorrower(as(db, "u_lo"), input), /already exists/);
  });

  it("verifying all configured mandatory documents marks KYC Verified", () => {
    const db = freshDb();
    const id = verifiedBorrower(db);
    assert.equal(db.borrowers.find((b) => b.id === id)!.kycStatus, "VERIFIED");
  });
});

describe("Module 3 — products", () => {
  it("rejects minimum principal above maximum", () => {
    const db = freshDb();
    const p = { ...db.products[0], id: "", code: "LN-NEW", principalMin: N(500_000), principalMax: N(200_000) };
    assert.throws(() => cmd.saveProduct(as(db, "u_admin"), p), /Minimum principal cannot exceed maximum principal/);
  });

  it("existing loans keep contracted terms after a product rate change", () => {
    const db = freshDb();
    const id = underReview(db, 300_000);
    const product = { ...db.products.find((p) => p.id === "prd_pers")!, annualRate: 20 };
    // The product is live, so the change waits for a second administrator (configuration dual control).
    assert.equal(cmd.saveProduct(as(db, "u_admin"), product).pending, true);
    const req = db.requests.find((r) => r.action === "CONFIG_CHANGE" && r.entityId === "prd_pers" && r.status === "PENDING")!;
    cmd.decideRequest(as(db, "u_admin2"), req.id, "approved");
    assert.equal(db.loans.find((l) => l.id === id)!.terms.annualRate, 18);
    assert.equal(db.products.find((p) => p.id === "prd_pers")!.annualRate, 20);
  });

  it("saving a product cannot change its status; activation still goes through approval", () => {
    const db = freshDb();
    const draft = db.products.find((p) => p.id === "prd_agri")!;
    assert.equal(draft.status, "DRAFT");
    const version = draft.version;
    cmd.saveProduct(as(db, "u_admin"), { ...draft, status: "ACTIVE", version: 99 });
    assert.equal(draft.status, "DRAFT");
    assert.equal(draft.version, version + 1);
    assert.equal(cmd.activateProduct(as(db, "u_admin"), "prd_agri").pending, true);
    assert.equal(draft.status, "PENDING_ACTIVATION");
  });
});

describe("Module 4 — origination, bureau, eligibility, underwriting", () => {
  it("submits with a preview of N installments whose principal sums to the request", () => {
    const db = freshDb();
    const id = underReview(db, 120_000, 6);
    const s = db.loans.find((l) => l.id === id)!.schedules[0];
    assert.equal(s.installments.length, 6);
    assert.equal(s.installments.reduce((a, i) => a + i.principal, 0), N(120_000));
  });

  it("sum of scheduled principal equals principal for flat and reducing methods", () => {
    const db = freshDb();
    for (const interestMethod of ["FLAT", "REDUCING_BALANCE"]) {
      const inst = buildSchedule(db.config, { principal: N(100_000) + 1, tenure: 7, startDate: "2026-01-31", terms: { frequency: "MONTHLY", interestMethod, annualRate: 18, fees: [] } });
      assert.equal(inst.reduce((a, i) => a + i.principal, 0), N(100_000) + 1);
    }
  });

  it("blocks principal above the product maximum", () => {
    const db = freshDb();
    const b = verifiedBorrower(db);
    assert.throws(() => cmd.createApplication(as(db, "u_lo"), { borrowerId: b, productId: "prd_sal", amount: N(600_000), tenure: 3, purpose: "PERSONAL" }, true), /exceeds the product maximum/);
  });

  it("automated eligibility pulls a bureau report and fails a 580 score with the PRD message", () => {
    const db = freshDb();
    const b = verifiedBorrower(db, "ID-100206");
    const id = cmd.createApplication(as(db, "u_lo"), { borrowerId: b, productId: "prd_pers", amount: N(50_000), tenure: 6, purpose: "PERSONAL" }, true).id!;
    const ev = db.loans.find((l) => l.id === id)!.automatedEligibility!;
    const rule = ev.results.find((r) => r.rule === "BUREAU_SCORE")!;
    assert.equal(rule.outcome, "FAILED");
    assert.equal(rule.detail, "Credit score 580 is below required minimum of 650");
    assert.equal(db.bureauReports.length, 1);
  });

  it("reuses an unexpired bureau report inside the validity window", () => {
    const db = freshDb();
    const b = verifiedBorrower(db, "ID-100205", 2_000_000);
    cmd.createApplication(as(db, "u_lo"), { borrowerId: b, productId: "prd_pers", amount: N(50_000), tenure: 6, purpose: "PERSONAL" }, true);
    db.config.settings.businessDate = "2026-10-11";
    cmd.createApplication(as(db, "u_lo"), { borrowerId: b, productId: "prd_sal", amount: N(50_000), tenure: 3, purpose: "PERSONAL" }, true);
    assert.equal(db.bureauReports.length, 1);
  });

  it("bureau outage flags the check for manual verification instead of passing", () => {
    const db = freshDb();
    db.config.bureauProfiles[0].simulateOutage = true;
    const b = verifiedBorrower(db);
    const id = cmd.createApplication(as(db, "u_lo"), { borrowerId: b, productId: "prd_pers", amount: N(50_000), tenure: 6, purpose: "PERSONAL" }, true).id!;
    const ev = db.loans.find((l) => l.id === id)!.automatedEligibility!;
    assert.equal(db.bureauReports[0].status, "UNAVAILABLE");
    assert.match(ev.results.find((r) => r.rule === "BUREAU")!.detail, /Flagged - Manual Verification Required/);
    assert.notEqual(ev.overall, "PASSED");
  });

  it("manual bureau check by a credit analyst is audited", () => {
    const db = freshDb();
    const id = underReview(db, 100_000);
    cmd.runEligibility(as(db, "u_ca"), id, "MANUAL", { forceFreshBureau: true });
    assert.ok(db.audit.some((a) => a.action === "BUREAU_INQUIRY" && a.actorId === "u_ca"));
  });

  it("rejection requires a reason; approval with an adjusted amount recalculates the schedule", () => {
    const db = freshDb();
    const id = underReview(db, 200_000);
    assert.throws(() => cmd.decideApplication(as(db, "u_ca"), id, { outcome: "REJECTED" }), /reason/);
    cmd.decideApplication(as(db, "u_ca"), id, { outcome: "APPROVED", amount: N(150_000) });
    const loan = db.loans.find((l) => l.id === id)!;
    assert.equal(loan.approvedAmount, N(150_000));
    assert.equal(loan.schedules[0].installments.reduce((a, i) => a + i.principal, 0), N(150_000));
  });
});

describe("Module 5 — disbursement", () => {
  it("disburses with a 2% upfront fee: gross 100000, fee 2000, net 98000, status Active", () => {
    const db = freshDb();
    const id = underReview(db, 100_000);
    cmd.decideApplication(as(db, "u_ca"), id, { outcome: "APPROVED" });
    cmd.disburse(as(db, "u_ops"), id, { date: "2026-12-10", channel: "BANK_TRANSFER", accountRef: "1", reference: "TXN-1001" });
    const loan = db.loans.find((l) => l.id === id)!;
    assert.equal(loan.status, "ACTIVE");
    assert.deepEqual([loan.disbursement!.gross, loan.disbursement!.fees, loan.disbursement!.net], [N(100_000), N(2_000), N(98_000)]);
    assert.equal(loan.schedules.at(-1)!.startDate, "2026-12-10");
  });

  it("blocks disbursement of a non-approved loan and of a cancelled loan", () => {
    const db = freshDb();
    const id = underReview(db, 100_000);
    assert.throws(() => cmd.disburse(as(db, "u_ops"), id, { date: "2026-10-01", channel: "BANK_TRANSFER", accountRef: "1", reference: "T" }), /Only "Approved" loans/);
    cmd.decideApplication(as(db, "u_ca"), id, { outcome: "APPROVED" });
    cmd.cancelLoan(as(db, "u_ops"), id, "Borrower withdrew request");
    assert.equal(db.loans.find((l) => l.id === id)!.status, "CANCELLED");
    assert.throws(() => cmd.disburse(as(db, "u_ops"), id, { date: "2026-10-01", channel: "BANK_TRANSFER", accountRef: "1", reference: "T" }));
  });
});

describe("Module 6 — repayments", () => {
  const schedule: Schedule = {
    version: 1,
    createdAt: "",
    reason: "",
    startDate: "2026-10-01",
    principal: N(8_000),
    annualRate: 0,
    tenure: 1,
    installments: [{ no: 1, dueDate: "2026-11-01", openingBalance: N(8_000), principal: N(8_000), interest: N(1_500), fee: 0, closingBalance: 0, penalty: N(500), penaltyAssessedOn: "2026-11-05", penaltyWaived: 0 }],
  };
  const opts = { waterfall: ["PENALTY", "INTEREST", "FEE", "PRINCIPAL"] as const, gracePeriodDays: 3, asOf: "2026-11-10", roundingMode: "HALF_UP" as const };
  const payment = (reference: string, amount: number, status: "POSTED" | "REVERSED" = "POSTED") => ({
    id: reference,
    reference,
    date: "2026-11-10",
    amount: N(amount),
    method: "BANK_TRANSFER",
    kind: "REGULAR" as const,
    scheduleVersion: 1,
    status,
    allocation: { penalty: 0, fee: 0, interest: 0, principal: 0, advance: 0 },
    postedBy: "",
    postedAt: `2026-11-10T0${reference.length}:00:00Z`,
  });

  it("allocates 7000 as penalty 500, interest 1500, principal 5000 → Partially Paid", () => {
    const pos = computePosition(schedule, [payment("PAY-501", 7_000)], { ...opts, waterfall: [...opts.waterfall] });
    assert.deepEqual(pos.allocations["PAY-501"], { penalty: N(500), fee: 0, interest: N(1_500), principal: N(5_000), advance: 0 });
    assert.equal(pos.installments[0].status, "PARTIALLY_PAID");
    assert.equal(pos.installments[0].outstanding, N(3_000));
  });

  it("settling the remaining 3000 marks the installment Paid; reversal restores it", () => {
    const paid = computePosition(schedule, [payment("PAY-501", 7_000), payment("PAY-5022", 3_000)], { ...opts, waterfall: [...opts.waterfall] });
    assert.equal(paid.installments[0].status, "PAID");
    const reversed = computePosition(schedule, [payment("PAY-501", 7_000), payment("PAY-5022", 3_000, "REVERSED")], { ...opts, waterfall: [...opts.waterfall] });
    assert.equal(reversed.installments[0].outstanding, N(3_000));
    assert.equal(reversed.installments[0].status, "PARTIALLY_PAID");
    assert.ok(reversed.installments[0].dpd > 0);
  });

  it("rejects a duplicate payment reference on the same loan without changing balances", () => {
    const db = freshDb();
    const id = underReview(db, 100_000);
    cmd.decideApplication(as(db, "u_ca"), id, { outcome: "APPROVED" });
    cmd.disburse(as(db, "u_ops"), id, { date: "2026-10-01", channel: "BANK_TRANSFER", accountRef: "1", reference: "T" });
    cmd.postRepayment(as(db, "u_ops"), id, { date: "2026-10-05", amount: N(5_000), method: "BANK_TRANSFER", reference: "PAY-501" });
    const loan = db.loans.find((l) => l.id === id)!;
    const before = cmd.positionOf(db, loan)!.principalOutstanding;
    assert.throws(() => cmd.postRepayment(as(db, "u_ops"), id, { date: "2026-10-06", amount: N(5_000), method: "BANK_TRANSFER", reference: "PAY-501" }), /already been posted/);
    assert.equal(cmd.positionOf(db, loan)!.principalOutstanding, before);
  });

  it("payoff settlement closes the loan as Closed - Paid Off", () => {
    const db = freshDb();
    const id = underReview(db, 100_000);
    cmd.decideApplication(as(db, "u_ca"), id, { outcome: "APPROVED" });
    cmd.disburse(as(db, "u_ops"), id, { date: "2026-10-01", channel: "BANK_TRANSFER", accountRef: "1", reference: "T" });
    db.config.settings.businessDate = "2026-11-15";
    const loan = db.loans.find((l) => l.id === id)!;
    const quote = payoffQuote(cmd.activeSchedule(loan)!, cmd.positionOf(db, loan)!.installments, "2026-11-15", "HALF_UP");
    cmd.postRepayment(as(db, "u_ops"), id, { date: "2026-11-15", amount: quote.total, method: "BANK_TRANSFER", reference: "PAY-900", kind: "PAYOFF" });
    assert.equal(loan.status, "CLOSED");
    assert.equal(cmd.positionOf(db, loan)!.principalOutstanding, 0);
  });
});

describe("Module 7 — delinquency, collections, restructuring", () => {
  function activeLoan(db: Db) {
    const id = underReview(db, 120_000);
    cmd.decideApplication(as(db, "u_ca"), id, { outcome: "APPROVED" });
    cmd.disburse(as(db, "u_ops"), id, { date: "2026-10-01", channel: "BANK_TRANSFER", accountRef: "1", reference: "T" });
    return db.loans.find((l) => l.id === id)!;
  }

  it("becomes Delinquent after the grace period with DPD counted from the due date, and cures on payment", () => {
    const db = freshDb();
    const loan = activeLoan(db);
    db.config.settings.businessDate = "2026-11-05";
    cmd.evaluateDelinquency(as(db, "u_ops"));
    const pos = cmd.positionOf(db, loan)!;
    assert.equal(loan.status, "DELINQUENT");
    assert.equal(pos.maxDpd, 4);
    assert.ok(pos.penaltyOutstanding > 0);
    cmd.postRepayment(as(db, "u_ops"), loan.id, { date: "2026-11-05", amount: pos.overdueAmount, method: "BANK_TRANSFER", reference: "CURE" });
    assert.equal(cmd.positionOf(db, loan)!.overdueAmount, 0);
    assert.equal(loan.status, "ACTIVE");
  });

  it("records an Open Promise-to-Pay", () => {
    const db = freshDb();
    const loan = activeLoan(db);
    cmd.recordPromise(as(db, "u_col"), loan.id, { amount: N(20_000), promiseDate: "2026-12-15" });
    assert.equal(loan.promises[0].status, "OPEN");
  });

  it("restructure (after checker approval) creates a new schedule and preserves the prior one", () => {
    const db = freshDb();
    const loan = activeLoan(db);
    db.config.settings.businessDate = "2026-11-10";
    cmd.evaluateDelinquency(as(db, "u_ops"));
    const principal = cmd.positionOf(db, loan)!.principalOutstanding;
    cmd.restructureLoan(as(db, "u_col"), loan.id, { tenure: 12, annualRate: 18, capitalizeArrears: false, reason: "Hardship restructure" });
    cmd.decideRequest(as(db, "u_hoc"), db.requests[0].id, true);
    assert.equal(loan.status, "RESTRUCTURED");
    assert.equal(loan.schedules.at(-1)!.installments.length, 12);
    assert.equal(loan.schedules.at(-1)!.principal, principal);
    assert.equal(loan.schedules.filter((s) => s.version > 0).length, 2);
  });

  it("write-off records amount and reason", () => {
    const db = freshDb();
    const loan = activeLoan(db);
    cmd.writeOffLoan(as(db, "u_ops"), loan.id, "UNCOLLECTIBLE_180", "");
    cmd.decideRequest(as(db, "u_hoc"), db.requests[0].id, true);
    assert.equal(loan.status, "ACTIVE", "write-off waits for the second workflow step");
    cmd.decideRequest(as(db, "u_sys"), db.requests[0].id, true);
    assert.equal(loan.status, "WRITTEN_OFF");
    assert.equal(loan.writeOff!.principal, N(120_000));
    assert.match(loan.writeOff!.reason, /Uncollectible after 180 DPD/);
  });
});

describe("Approval workflow", () => {
  it("routes approvals above the analyst step to the Head of Credit (recommend, then approve)", () => {
    const db = freshDb();
    const id = underReview(db, 750_000, 12);
    const res = cmd.decideApplication(as(db, "u_ca"), id, { outcome: "RECOMMENDED" });
    assert.equal(res.pending, true);
    assert.equal(db.loans.find((l) => l.id === id)!.status, "UNDER_REVIEW");
    const req = db.requests.find((r) => r.action === "LOAN_APPROVAL")!;
    assert.equal(req.steps!.find((s) => s.status === "current")!.name, "Head of Credit approval");
    cmd.decideApplication(as(db, "u_hoc"), id, { outcome: "APPROVED" });
    assert.equal(db.loans.find((l) => l.id === id)!.status, "APPROVED");
    assert.equal(req.status, "APPROVED");
  });

  it("does not let one user decide two steps of the same request", () => {
    const db = freshDb();
    const id = underReview(db, 750_000, 12);
    cmd.decideApplication(as(db, "u_hoc"), id, { outcome: "RECOMMENDED" });
    assert.throws(() => cmd.decideApplication(as(db, "u_hoc"), id, { outcome: "APPROVED" }), /already decided a step/);
  });

  it("skips steps whose condition is false (small waiver needs one approver)", () => {
    const db = freshDb();
    const def = db.config.workflows.find((w) => w.action === "PENALTY_WAIVER")!;
    const steps = instantiateSteps(def, { amount: 5_000 }, "2026-10-01T00:00:00Z");
    assert.deepEqual(steps.map((s) => s.status), ["current", "skipped"]);
  });

  it("returning a loan approval sends the application back to the officer", () => {
    const db = freshDb();
    const id = underReview(db, 300_000);
    cmd.decideApplication(as(db, "u_ca"), id, { outcome: "RETURNED", reason: "Missing bank statements" });
    assert.equal(db.loans.find((l) => l.id === id)!.status, "RETURNED");
  });
});

describe("Avanti registers and statements (sample data)", () => {
  const db = fixtureDb();
  const f = (m: number) => m / 100;

  it("reproduces the statement of comprehensive income for November 2026", () => {
    const s = tr.incomeStatement(db, "2026-11");
    assert.equal(f(s.grossRevenue), 11_080_000);
    assert.equal(f(s.investmentCost), 4_125_001);
    assert.equal(f(s.netRevenue), 6_954_999);
    assert.equal(f(s.grossIncome), 7_154_999);
    assert.equal(f(s.provision.amount), 715_499.9);
    assert.equal(f(s.totalExpenses), 3_615_499.9);
    assert.equal(f(s.netIncome), 3_539_499.1);
    assert.equal(f(s.tax.amount), 707_899.82);
    assert.equal(f(s.netIncomeAfterTax), 2_831_599.28);
  });

  it("reproduces the statement of financial position", () => {
    const p = tr.financialPosition(db, "2026-11");
    assert.equal(f(p.loansAndAdvances), 154_562_323);
    assert.equal(f(p.totalCurrentAssets), 241_212_323);
    assert.equal(f(p.totalFixedAssets), 17_000_000);
    assert.equal(f(p.totalAssets), 258_212_323);
    assert.equal(f(p.investments), 225_000_000);
    assert.equal(f(p.securityDeposits), 12_600_000);
    assert.equal(f(p.capital), 20_612_323);
  });

  it("reproduces the loan register totals", () => {
    const rows = tr.loanRegister(db, "2026-11-30");
    const sum = (k: "loanAmount" | "interestAmount" | "instalment" | "principalBalance" | "loanBalance" | "securityDeposit") => f(rows.reduce((a, r) => a + r[k], 0));
    assert.equal(sum("loanAmount"), 252_000_000);
    assert.equal(sum("interestAmount"), 11_080_000);
    assert.equal(sum("instalment"), 62_746_668);
    assert.equal(sum("principalBalance"), 149_833_334);
    assert.equal(sum("loanBalance"), 154_562_323);
    assert.equal(sum("securityDeposit"), 12_600_000);
  });

  it("computes investment interest per the register (22% p.a., rounded up to whole naira)", () => {
    const byName = (n: string) => db.investments.find((i) => db.investors.find((x) => x.id === i.investorId)!.name === n)!;
    assert.equal(f(byName("SAMSON BEYIOKU").monthlyInterest), 733_334);
    assert.equal(f(byName("OLANIKE BEYIOKU").monthlyInterest), 916_667);
    assert.equal(byName("FEMI BEYIOKU").maturityDate, "2027-01-15");
  });

  it("resolves month/day dates using tenor and maturity and records the finding", () => {
    const classic = db.loans.find((l) => l.migration?.sourceRow === "1")!;
    assert.equal(classic.disbursement!.date, "2026-06-02");
    assert.ok(classic.migration!.exceptions.some((e) => e.includes("month/day")));
  });

  it("supports tenors in years", () => {
    assert.equal(tr.tenorToMonths(db.config, { value: 2, unit: "YEARS" }), 24);
    assert.equal(tr.parseTenor(db.config, "1 year").months, 12);
  });
});

describe("Security deposit", () => {
  it("applying a held deposit posts it as a repayment through the waterfall", () => {
    const db = fixtureDb();
    const loan = db.loans.find((l) => l.migration?.sourceRow === "1")!;
    const before = cmd.positionOf(db, loan)!.loanBalance;
    tr.securityDepositAction(as(db, "u_ops"), loan.id, "APPLY", "SD-0001");
    assert.equal(loan.securityDeposit!.status, "APPLIED");
    assert.equal(loan.repayments.at(-1)!.amount, loan.securityDeposit!.amount);
    assert.equal(cmd.positionOf(db, loan)!.loanBalance, before - loan.securityDeposit!.amount);
  });

  it("a held deposit cannot be refunded while the loan is running (rule-controlled)", () => {
    const db = fixtureDb();
    const loan = db.loans.find((l) => l.migration?.sourceRow === "2")!;
    assert.throws(() => tr.securityDepositAction(as(db, "u_ops"), loan.id, "REFUND", "RF-1"), /once the loan is closed/);
  });
});

/**
 * Products, origination, credit bureau and underwriting (PRD Modules 3–4): the scenarios not covered by
 * prd-scenarios.test.ts plus the connector configuration, loan documents, application edits and approval conditions.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fixtureEmptyDb } from "../mock/testing-fixtures";
import { addDays } from "./dates";
import * as cmd from "./commands";
import { evaluateEligibility } from "./eligibility";
import { buildSchedule } from "./schedule";
import type { Db, Loan } from "./types";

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
    name: `Borrower ${primaryId}`,
    primaryId,
    dateOfBirth: "1990-01-01",
    phone: "+2348000000000",
    email: "b@example.com",
    address: "Lagos",
    monthlyIncome: N(income),
    monthlyObligations: 0,
  }).id!;
  for (const t of cmd.requiredDocuments(db.config, "INDIVIDUAL")) cmd.uploadBorrowerDocument(as(db, "u_lo"), id, { typeCode: t, fileName: `${t}.pdf`, size: 1 });
  for (const d of db.borrowers.find((b) => b.id === id)!.documents) cmd.setDocumentStatus(as(db, "u_lo2"), id, d.id, "VERIFIED");
  return id;
}

function submit(db: Db, borrowerId: string, amount: number, tenure = 6, productId = "prd_pers"): Loan {
  const id = cmd.createApplication(as(db, "u_lo"), { borrowerId, productId, amount: N(amount), tenure, purpose: "PERSONAL" }, true).id!;
  return db.loans.find((l) => l.id === id)!;
}

function underReview(db: Db, amount: number, tenure = 6, borrowerId = verifiedBorrower(db)): Loan {
  const loan = submit(db, borrowerId, amount, tenure);
  cmd.startReview(as(db, "u_ca"), loan.id);
  return loan;
}

const moveBusinessDate = (db: Db, days: number) => (db.config.settings.businessDate = addDays(db.config.settings.businessDate, days));
const pers = (db: Db) => db.products.find((p) => p.id === "prd_pers")!;
const profile = (db: Db) => db.config.bureauProfiles.find((p) => p.active)!;

describe("Module 3 — product creation and activation", () => {
  it("creates a product as Draft, activates it through approval, and accepts new applications under it", () => {
    const db = freshDb();
    const draft = { ...pers(db), id: "", code: "LN-PERS-02", name: "Personal Loan II", principalMin: N(10_000), principalMax: N(1_000_000), tenureMin: 3, tenureMax: 24, annualRate: 18 };
    draft.eligibility = { ...draft.eligibility, minBureauScore: 650 };
    const id = cmd.saveProduct(as(db, "u_admin"), draft).id!;
    const product = db.products.find((p) => p.id === id)!;
    assert.equal(product.status, "DRAFT");
    const b = verifiedBorrower(db);
    assert.throws(() => cmd.createApplication(as(db, "u_lo"), { borrowerId: b, productId: id, amount: N(100_000), tenure: 6, purpose: "PERSONAL" }, true), /is not active/);
    assert.equal(cmd.activateProduct(as(db, "u_admin"), id).pending, true);
    const req = db.requests.find((r) => r.action === "PRODUCT_ACTIVATION" && r.entityId === id && r.status === "PENDING")!;
    cmd.decideRequest(as(db, "u_admin2"), req.id, "approved");
    assert.equal(product.status, "ACTIVE");
    const loanId = cmd.createApplication(as(db, "u_lo"), { borrowerId: b, productId: id, amount: N(100_000), tenure: 6, purpose: "PERSONAL" }, true).id!;
    assert.equal(db.loans.find((l) => l.id === loanId)!.status, "SUBMITTED");
  });

  it("validates tenure units, operating tenure and connector overrides on the product", () => {
    const db = freshDb();
    const bad = { ...pers(db), id: "", code: "LN-BAD", tenureUnit: "FORTNIGHTS", eligibility: { ...pers(db).eligibility, bureauValidityDays: -1, requiredLoanDocuments: ["NOPE"] } };
    assert.throws(() => cmd.saveProduct(as(db, "u_admin"), bad), /configured tenure unit.*validity window cannot be negative.*configured document types/s);
  });
});

describe("Module 4.1 — application submission and edits", () => {
  it("saves a submitted application with a unique reference and status Submitted", () => {
    const db = freshDb();
    const b = verifiedBorrower(db);
    const first = submit(db, b, 120_000);
    const second = submit(db, b, 60_000, 3);
    assert.equal(first.status, "SUBMITTED");
    assert.equal(first.schedules[0].installments.length, 6);
    assert.notEqual(first.ref, second.ref);
    assert.ok(first.ref.startsWith(db.config.settings.loanRefPrefix));
  });

  it("edits a returned application, audits the changes and resubmits it", () => {
    const db = freshDb();
    const loan = underReview(db, 200_000);
    cmd.decideApplication(as(db, "u_ca"), loan.id, { outcome: "RETURNED", reason: "Reduce the amount to fit affordability" });
    assert.equal(loan.status, "RETURNED");
    cmd.updateApplication(as(db, "u_lo"), loan.id, { amount: N(100_000), tenure: 4 });
    assert.equal(loan.requestedAmount, N(100_000));
    assert.equal(loan.tenure, 4);
    assert.equal(loan.schedules[0].installments.reduce((a, i) => a + i.principal, 0), N(100_000));
    const entry = db.audit.find((a) => a.action === "APPLICATION_UPDATED" && a.entityId === loan.id)!;
    assert.deepEqual(entry.changes?.map((c) => c.field).sort(), ["requestedAmount", "tenure"]);
    cmd.submitApplication(as(db, "u_lo"), loan.id);
    assert.equal(loan.status, "SUBMITTED");
  });

  it("refuses edits outside draft/returned and out-of-bounds edits", () => {
    const db = freshDb();
    const loan = underReview(db, 200_000);
    assert.throws(() => cmd.updateApplication(as(db, "u_lo"), loan.id, { amount: N(150_000) }), /Only draft or returned/);
    cmd.decideApplication(as(db, "u_ca"), loan.id, { outcome: "RETURNED", reason: "Please correct the tenure" });
    assert.throws(() => cmd.updateApplication(as(db, "u_lo"), loan.id, { tenure: 99 }), /Tenure must be between 3 and 24 months/);
    assert.equal(loan.tenure, 6);
  });

  it("schedules honour the first-repayment grace and the product tenure unit", () => {
    const db = freshDb();
    const terms = { frequency: "MONTHLY", interestMethod: "REDUCING_BALANCE", annualRate: 18, fees: [] };
    const base = buildSchedule(db.config, { principal: N(120_000), tenure: 12, startDate: "2026-01-31", terms });
    const grace = buildSchedule(db.config, { principal: N(120_000), tenure: 12, startDate: "2026-01-31", terms: { ...terms, firstRepaymentGraceDays: 10 } });
    assert.equal(base[0].dueDate, "2026-02-28");
    assert.equal(grace[0].dueDate, "2026-03-10");
    const years = buildSchedule(db.config, { principal: N(120_000), tenure: 1, startDate: "2026-01-31", terms: { ...terms, tenureUnit: "YEARS" } });
    assert.equal(years.length, 12);
    assert.equal(years.reduce((a, i) => a + i.principal, 0), N(120_000));
  });
});

describe("Module 4.2 — credit bureau connector and eligibility", () => {
  it("automated eligibility invokes the connector and passes when criteria are met (score 710, 0 defaults)", () => {
    const db = freshDb();
    const loan = submit(db, verifiedBorrower(db, "ID-998877"), 120_000);
    const report = db.bureauReports.find((r) => r.id === loan.bureauReportId)!;
    assert.equal(report.status, "SUCCESS");
    assert.equal(report.score, 710);
    assert.equal(report.defaults, 0);
    assert.ok(report.bureauRef);
    assert.equal(report.inquiredAt, `${db.config.settings.businessDate}T10:00:00.000Z`);
    assert.equal(report.trigger, "AUTOMATED");
    const ev = loan.automatedEligibility!;
    assert.equal(ev.results.find((r) => r.rule === "BUREAU_SCORE")!.outcome, "PASSED");
    assert.equal(ev.results.find((r) => r.rule === "BUREAU_DEFAULTS")!.outcome, "PASSED");
    assert.equal(ev.overall, "PASSED");
    assert.equal(ev.bureauReportId, report.id);
  });

  it("reuses an unexpired report (10 days old, score 720) and evaluates against it", () => {
    const db = freshDb();
    const b = verifiedBorrower(db, "ID-100205");
    const first = submit(db, b, 60_000);
    moveBusinessDate(db, 10);
    const second = submit(db, b, 60_000);
    assert.equal(db.bureauReports.length, 1);
    assert.equal(second.bureauReportId, first.bureauReportId);
    assert.match(second.automatedEligibility!.results.find((r) => r.rule === "BUREAU_SCORE")!.detail, /Credit score 720 meets minimum of 650/);
  });

  it("pulls a fresh report once the validity window (or the product override) has passed", () => {
    const db = freshDb();
    const b = verifiedBorrower(db, "ID-100205");
    submit(db, b, 60_000);
    moveBusinessDate(db, profile(db).validityDays + 1);
    submit(db, b, 60_000);
    assert.equal(db.bureauReports.length, 2);
    pers(db).eligibility.bureauValidityDays = 5;
    moveBusinessDate(db, 6);
    submit(db, b, 60_000);
    assert.equal(db.bureauReports.length, 3);
  });

  it("reads the response through the field mappings and maps the score to a configured risk band", () => {
    const db = freshDb();
    const loan = submit(db, verifiedBorrower(db, "ID-998877"), 120_000);
    const report = db.bureauReports.find((r) => r.id === loan.bureauReportId)!;
    assert.equal(profile(db).fieldMappings.score, "report.creditScore");
    assert.equal(JSON.parse(report.raw!).report.creditScore, 710);
    assert.equal(report.summary!.score, 710);
    assert.equal(report.summary!.identifier, "ID-998877");
    assert.equal(report.riskBand, "Good");
    pers(db).eligibility.minRiskBand = "Excellent";
    const ev = cmd.runEligibility(as(db, "u_ca"), loan.id, "MANUAL");
    const band = ev.results.find((r) => r.rule === "BUREAU_BAND")!;
    assert.equal(band.outcome, "FAILED");
    assert.match(band.detail, /band Good; minimum band Excellent/);
  });

  it("records a timeout as Unavailable / Pending Retry and flags the check for manual verification", () => {
    const db = freshDb();
    profile(db).timeoutMs = 100;
    const loan = submit(db, verifiedBorrower(db, "ID-998877"), 120_000);
    const report = db.bureauReports.find((r) => r.id === loan.bureauReportId)!;
    assert.equal(report.status, "UNAVAILABLE");
    assert.match(String(report.summary!.reason), /Timed out after 100 ms/);
    const rule = loan.automatedEligibility!.results.find((r) => r.rule === "BUREAU")!;
    assert.equal(rule.outcome, "FLAGGED");
    assert.match(rule.detail, /Flagged - Manual Verification Required/);
  });

  it("retries an unavailable inquiry, links the retry and re-evaluates the application", () => {
    const db = freshDb();
    profile(db).simulateOutage = true;
    const loan = submit(db, verifiedBorrower(db, "ID-998877"), 120_000);
    const failed = db.bureauReports.find((r) => r.id === loan.bureauReportId)!;
    assert.equal(failed.status, "UNAVAILABLE");
    profile(db).simulateOutage = false;
    const r = cmd.retryBureauCheck(as(db, "u_ca"), failed.id);
    const fresh = db.bureauReports.find((x) => x.id === r.reportId)!;
    assert.equal(fresh.status, "SUCCESS");
    assert.equal(failed.retriedBy, fresh.id);
    assert.equal(loan.bureauReportId, fresh.id);
    assert.equal(loan.automatedEligibility!.results.find((x) => x.rule === "BUREAU_SCORE")!.outcome, "PASSED");
    assert.ok(db.audit.some((a) => a.action === "BUREAU_RETRY" && a.actorId === "u_ca"));
    assert.throws(() => cmd.retryBureauCheck(as(db, "u_ca"), failed.id), /already been retried/);
  });

  it("invokes the bureau when only a maximum-defaults rule is configured", () => {
    const db = freshDb();
    Object.assign(pers(db).eligibility, { bureauCheckRequired: false, minBureauScore: null, maxBureauDefaults: 0 });
    const loan = submit(db, verifiedBorrower(db, "ID-100206"), 60_000);
    assert.ok(loan.bureauReportId);
    assert.equal(loan.automatedEligibility!.results.find((r) => r.rule === "BUREAU_DEFAULTS")!.outcome, "FAILED");
  });

  it("runs automated eligibility on the move to Under Review when configured", () => {
    const db = freshDb();
    Object.assign(pers(db).eligibility, { automatedOnSubmit: false, automatedOnReview: true });
    const loan = submit(db, verifiedBorrower(db), 120_000);
    assert.equal(loan.automatedEligibility, undefined);
    cmd.startReview(as(db, "u_ca"), loan.id);
    assert.equal(loan.automatedEligibility!.trigger, "AUTOMATED");
  });

  it("records collateral verification as satisfying the requirement above 250000", () => {
    const db = freshDb();
    const loan = underReview(db, 400_000, 12);
    assert.equal(loan.automatedEligibility!.results.find((r) => r.rule === "COLLATERAL")!.outcome, "FLAGGED");
    cmd.addCollateral(as(db, "u_lo"), loan.id, { typeCode: db.config.lookups.collateralTypes[0].code, description: "Toyota Corolla 2020", valuation: N(400_000), lienStatus: "REGISTERED", verification: "PENDING" });
    cmd.setCollateralVerification(as(db, "u_ca"), loan.id, loan.collateral[0].id, "VERIFIED");
    const ev = cmd.runEligibility(as(db, "u_ca"), loan.id, "MANUAL");
    const rule = ev.results.find((r) => r.rule === "COLLATERAL")!;
    assert.equal(rule.outcome, "PASSED");
    assert.match(rule.detail, /Collateral requirement satisfied/);
    assert.ok(db.audit.some((a) => a.action === "COLLATERAL_VERIFICATION" && a.entityId === loan.id));
  });

  it("applies the collateral coverage ratio and the registered-lien requirement", () => {
    const db = freshDb();
    Object.assign(pers(db).eligibility, { collateralCoverageRatio: 120, collateralLienRequired: true });
    const loan = underReview(db, 400_000, 12);
    cmd.addCollateral(as(db, "u_lo"), loan.id, { typeCode: db.config.lookups.collateralTypes[0].code, description: "Land", valuation: N(450_000), lienStatus: "REGISTERED", verification: "VERIFIED" });
    assert.equal(cmd.runEligibility(as(db, "u_ca"), loan.id, "MANUAL").results.find((r) => r.rule === "COLLATERAL")!.outcome, "FLAGGED");
    cmd.addCollateral(as(db, "u_lo"), loan.id, { typeCode: db.config.lookups.collateralTypes[0].code, description: "Car (lien pending)", valuation: N(100_000), lienStatus: "PENDING", verification: "VERIFIED" });
    assert.equal(cmd.runEligibility(as(db, "u_ca"), loan.id, "MANUAL").results.find((r) => r.rule === "COLLATERAL")!.outcome, "FLAGGED");
    cmd.addCollateral(as(db, "u_lo"), loan.id, { typeCode: db.config.lookups.collateralTypes[0].code, description: "Shop", valuation: N(50_000), lienStatus: "REGISTERED", verification: "VERIFIED" });
    assert.equal(cmd.runEligibility(as(db, "u_ca"), loan.id, "MANUAL").results.find((r) => r.rule === "COLLATERAL")!.outcome, "PASSED");
  });

  it("checks the exposure cap and the operating tenure of business borrowers", () => {
    const db = freshDb();
    const rules = { ...pers(db).eligibility, maxExposure: N(500_000), minOperatingYears: 2, bureauCheckRequired: false, minBureauScore: null, maxBureauDefaults: null, collateralRequiredAbove: null };
    const borrower = { ...db.borrowers[0], kycStatus: "VERIFIED", operatingSince: "2025-06-01" } as never;
    const base = { rules, borrower, ageApplies: false, amount: N(200_000), newMonthlyInstallment: 0, activeLoanCount: 0, internalOverdue: 0, collateral: [], asOf: "2026-10-01", format: String };
    const r = evaluateEligibility({ ...base, operatingTenureApplies: true, existingExposure: N(350_000) }).results;
    assert.equal(r.find((x) => x.rule === "EXPOSURE")!.outcome, "FAILED");
    assert.equal(r.find((x) => x.rule === "OPERATING_TENURE")!.outcome, "FAILED");
    const ok = evaluateEligibility({ ...base, borrower: { ...(borrower as object), operatingSince: "2020-01-01" } as never, operatingTenureApplies: true, existingExposure: N(100_000) }).results;
    assert.equal(ok.find((x) => x.rule === "EXPOSURE")!.outcome, "PASSED");
    assert.equal(ok.find((x) => x.rule === "OPERATING_TENURE")!.outcome, "PASSED");
  });

  it("records a manual eligibility override only with a justification", () => {
    const db = freshDb();
    const loan = underReview(db, 50_000, 6, verifiedBorrower(db, "ID-100206"));
    assert.equal(loan.automatedEligibility!.overall, "FAILED");
    assert.throws(() => cmd.signOffEligibility(as(db, "u_ca"), loan.id, "PASSED", ""), /justification/i);
    cmd.signOffEligibility(as(db, "u_ca"), loan.id, "PASSED", "Defaults settled; clearance letter on file");
    assert.equal(loan.signOff!.override, true);
    assert.equal(loan.signOff!.notes, "Defaults settled; clearance letter on file");
    const entry = db.audit.find((a) => a.action === "ELIGIBILITY_OVERRIDE" && a.entityId === loan.id)!;
    assert.equal(entry.actorId, "u_ca");
    assert.equal(entry.reason, "Defaults settled; clearance letter on file");
  });
});

describe("Module 4.2.4 — loan documents", () => {
  it("attaches loan documents, requires a different verifier, and feeds the required-documents rule", () => {
    const db = freshDb();
    pers(db).eligibility.requiredLoanDocuments = ["LOAN_AGREEMENT"];
    const loan = underReview(db, 120_000);
    assert.equal(loan.automatedEligibility!.results.find((r) => r.rule === "LOAN_DOCUMENTS")!.outcome, "FLAGGED");
    assert.throws(() => cmd.uploadLoanDocument(as(db, "u_lo"), loan.id, { typeCode: "NOT_A_TYPE", fileName: "x.pdf", size: 1 }), /configured document type/);
    const docId = cmd.uploadLoanDocument(as(db, "u_lo"), loan.id, { typeCode: "LOAN_AGREEMENT", fileName: "offer.pdf", size: 2048 }).id!;
    assert.throws(() => cmd.setLoanDocumentStatus(as(db, "u_lo"), loan.id, docId, "VERIFIED"), /different user must verify/);
    assert.throws(() => cmd.setLoanDocumentStatus(as(db, "u_ca"), loan.id, docId, "REJECTED", ""), /reason/i);
    cmd.setLoanDocumentStatus(as(db, "u_ca"), loan.id, docId, "VERIFIED");
    assert.equal(loan.documents[0].verifiedBy, db.users.find((u) => u.id === "u_ca")!.name);
    assert.equal(cmd.runEligibility(as(db, "u_ca"), loan.id, "MANUAL").results.find((r) => r.rule === "LOAN_DOCUMENTS")!.outcome, "PASSED");
  });
});

describe("Module 4.3 — underwriting decisions", () => {
  it("rejection without a reason is refused and the application stays Under Review", () => {
    const db = freshDb();
    const loan = underReview(db, 200_000);
    assert.throws(() => cmd.decideApplication(as(db, "u_ca"), loan.id, { outcome: "REJECTED" }), /reason/i);
    assert.equal(loan.status, "UNDER_REVIEW");
  });

  it("approves an adjusted principal of 150000 and recalculates the schedule", () => {
    const db = freshDb();
    const loan = underReview(db, 200_000);
    cmd.decideApplication(as(db, "u_ca"), loan.id, { outcome: "APPROVED", amount: N(150_000) });
    assert.equal(loan.status, "APPROVED");
    assert.equal(loan.approvedAmount, N(150_000));
    assert.equal(loan.schedules[0].installments.reduce((a, i) => a + i.principal, 0), N(150_000));
  });

  it("captures approval conditions one per line and lets operations mark them satisfied", () => {
    const db = freshDb();
    const loan = underReview(db, 200_000);
    cmd.decideApplication(as(db, "u_ca"), loan.id, { outcome: "APPROVED", conditions: "Perfect lien on collateral\n\nSigned guarantor form received" });
    assert.deepEqual(loan.conditions!.map((c) => [c.text, c.satisfied]), [
      ["Perfect lien on collateral", false],
      ["Signed guarantor form received", false],
    ]);
    assert.throws(() => cmd.satisfyApprovalCondition(as(db, "u_lo"), loan.id, loan.conditions![0].id), /permission/i);
    cmd.satisfyApprovalCondition(as(db, "u_ops"), loan.id, loan.conditions![0].id, "Lien registered");
    assert.equal(loan.conditions![0].satisfied, true);
    assert.equal(loan.conditions![0].satisfiedBy, db.users.find((u) => u.id === "u_ops")!.name);
    assert.ok(db.audit.some((a) => a.action === "APPROVAL_CONDITION_SATISFIED" && a.entityId === loan.id));
  });
});

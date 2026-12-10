/**
 * Loan journal completeness (TD-012) and approver / portal administration (TD-013, TD-015).
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fixtureEmptyDb, fixtureDb } from "../mock/testing-fixtures";
import * as cmd from "./commands";
import { createUser, eligibleApprovers, MIN_DISTINCT_APPROVERS, setUserStatus, updateUser } from "./identity";
import { accountFor, journalBalances } from "./journal";
import * as tr from "./treasury";
import type { Db, Loan } from "./types";

const N = (major: number) => major * 100;

function as(db: Db, userId: string) {
  const actor = db.users.find((u) => u.id === userId)!;
  return { db, actor, now: `${db.config.settings.businessDate}T10:00:00.000Z`, blocked: [] } as cmd.Ctx;
}

const passingIds = ["ID-998877", "ID-100205", "ID-100201", "ID-100203", "ID-100208", "ID-100209", "ID-100210"];

function verifiedBorrower(db: Db, primaryId: string) {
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

/** A disbursed loan on the personal product (2% upfront fee, 3 grace days, 5% penalty). */
function active(db: Db, amount: number, date: string, tenure = 6): Loan {
  db.config.settings.businessDate = date;
  const borrowerId = verifiedBorrower(db, passingIds[db.borrowers.length]);
  const id = cmd.createApplication(as(db, "u_lo"), { borrowerId, productId: "prd_pers", amount: N(amount), tenure, purpose: "PERSONAL" }, true).id!;
  cmd.startReview(as(db, "u_ca"), id);
  cmd.decideApplication(as(db, "u_ca"), id, { outcome: "APPROVED" });
  cmd.disburse(as(db, "u_ops"), id, { date, channel: "BANK_TRANSFER", accountRef: "0123456789", reference: `TXN-${id}` });
  return db.loans.find((l) => l.id === id)!;
}

const disableWorkflow = (db: Db, action: string) => (db.config.workflows.find((w) => w.action === action)!.enabled = false);

/** Every entry balances, and the receivable / deposit / advance accounts equal the loan's derived balances. */
function assertJournalMatches(db: Db, loan: Loan) {
  for (const j of loan.journal ?? []) assert.equal(j.lines.reduce((a, l) => a + l.debit - l.credit, 0), 0, `${loan.ref}: ${j.type} is unbalanced`);
  const bal = journalBalances(loan);
  const acc = (role: Parameters<typeof accountFor>[1]) => bal[accountFor(db.config, role)] ?? 0;
  const pos = cmd.positionOf(db, loan);
  const closedOut = loan.status === "WRITTEN_OFF";
  assert.equal(acc("LOANS_RECEIVABLE"), closedOut ? 0 : (pos?.principalOutstanding ?? 0), `${loan.ref}: principal receivable`);
  assert.equal(acc("PENALTY_RECEIVABLE"), closedOut ? 0 : (pos?.penaltyOutstanding ?? 0), `${loan.ref}: penalty receivable`);
  assert.equal(0 - acc("ADVANCE_CREDIT"), closedOut ? 0 : (pos?.advanceCredit ?? 0), `${loan.ref}: advance credit`);
  assert.equal(0 - acc("SECURITY_DEPOSIT"), loan.securityDeposit?.status === "HELD" ? loan.securityDeposit.amount : 0, `${loan.ref}: security deposit held`);
}

describe("TD-012 — loan journal completeness", () => {
  it("opens every migrated loan with a balanced opening-balance entry matching its position", () => {
    const db = fixtureDb();
    const migrated = db.loans.filter((l) => l.migration);
    assert.ok(migrated.length > 0);
    for (const loan of migrated) {
      const opening = loan.journal?.find((j) => j.type === "OPENING_BALANCE");
      assert.ok(opening, `${loan.ref} has no opening entry`);
      assert.equal(opening.date, loan.schedules.find((s) => s.version === Math.max(...loan.schedules.map((x) => x.version)))!.startDate);
      assertJournalMatches(db, loan);
    }
  });

  it("leaves the finance statements unchanged (they are not derived from the loan journal)", () => {
    const db = fixtureDb();
    const before = JSON.stringify([tr.incomeStatement(db, "2026-11"), tr.financialPosition(db, "2026-11")]);
    for (const loan of db.loans) loan.journal = [];
    assert.equal(JSON.stringify([tr.incomeStatement(db, "2026-11"), tr.financialPosition(db, "2026-11")]), before);
  });

  it("adjusts earlier payments' entries when a back-dated payment re-allocates them", () => {
    const db = fixtureEmptyDb("2026-10-01");
    const loan = active(db, 120_000, "2026-10-01");
    const due1 = cmd.activeSchedule(loan)!.installments[0];
    db.config.settings.businessDate = "2026-12-20";
    cmd.evaluateDelinquency(as(db, "u_col"));
    const ops = as(db, "u_ops");
    cmd.postRepayment(ops, loan.id, { date: "2026-12-20", amount: N(15_000), method: "BANK_TRANSFER", reference: "LATE-1" });
    // An earlier-dated payment re-orders allocation: LATE-1 now settles less of the earliest installment.
    cmd.postRepayment(ops, loan.id, { date: due1.dueDate, amount: N(10_000), method: "BANK_TRANSFER", reference: "EARLY-1" });
    assertJournalMatches(db, loan);
    const adj = loan.journal!.filter((j) => j.type === "ALLOCATION_ADJUSTMENT");
    assert.ok(adj.length > 0, "the back-dated payment re-allocated LATE-1");
    assert.ok(adj.every((j) => j.reference === "LATE-1"), "only the re-allocated payment is adjusted");
    // Reversing the re-allocated payment mirrors its original entry plus adjustments.
    cmd.reverseRepayment(as(db, "u_ops"), loan.id, loan.repayments.find((r) => r.reference === "LATE-1")!.id, "Posted against the wrong account");
    assertJournalMatches(db, loan);
  });

  it("keeps the journal in step through penalties, waivers, restructure with capitalisation and write-off", () => {
    const db = fixtureEmptyDb("2026-10-01");
    for (const w of ["PENALTY_WAIVER", "RESTRUCTURE", "WRITE_OFF", "REPAYMENT_REVERSAL"]) disableWorkflow(db, w);
    const a = active(db, 100_000, "2026-10-01");
    const b = active(db, 90_000, "2026-10-01");
    db.config.settings.businessDate = "2026-12-15";
    cmd.evaluateDelinquency(as(db, "u_col"));
    for (const loan of [a, b]) assertJournalMatches(db, loan);
    const pos = cmd.positionOf(db, a)!;
    assert.ok(pos.penaltyOutstanding > 0, "penalties assessed");
    cmd.requestPenaltyWaiver(as(db, "u_col"), a.id, Math.min(N(100), pos.penaltyOutstanding), "Goodwill on first default");
    assertJournalMatches(db, a);
    cmd.restructureLoan(as(db, "u_col"), a.id, { tenure: 12, annualRate: 20, capitalizeArrears: true, reason: "Hardship restructure" });
    assert.ok(a.journal!.some((j) => j.type === "RESTRUCTURE"));
    assertJournalMatches(db, a);
    cmd.restructureLoan(as(db, "u_col"), b.id, { tenure: 12, annualRate: 20, capitalizeArrears: false, reason: "Hardship restructure" });
    assertJournalMatches(db, b);
    cmd.writeOffLoan(as(db, "u_ops"), b.id, db.config.lookups.writeOffReasons[0].code, "Uncollectable");
    assertJournalMatches(db, b);
  });
});

describe("TD-013 — configuration approvals keep enough approvers", () => {
  it("counts only active staff users holding an approver role of the enabled workflow", () => {
    const db = fixtureEmptyDb("2026-12-10");
    const n = eligibleApprovers(db, "CONFIG_CHANGE").length;
    assert.ok(n >= MIN_DISTINCT_APPROVERS);
    const borrowerUser = db.users.find((u) => u.borrowerId);
    if (borrowerUser) assert.ok(!eligibleApprovers(db, "CONFIG_CHANGE").includes(borrowerUser));
    db.config.workflows.find((w) => w.action === "CONFIG_CHANGE")!.enabled = false;
    assert.equal(eligibleApprovers(db, "CONFIG_CHANGE").length, 0);
  });

  it("refuses suspending or re-roling the approvers below two, and allows it otherwise", () => {
    const db = fixtureEmptyDb("2026-12-10");
    const admin = as(db, "u_sys");
    const approvers = eligibleApprovers(db, "CONFIG_CHANGE").filter((u) => u.id !== "u_sys");
    // Suspend approvers (other than the acting admin) while at least two remain.
    while (eligibleApprovers(db, "CONFIG_CHANGE").length > MIN_DISTINCT_APPROVERS) {
      const next = approvers.find((u) => u.status === "ACTIVE")!;
      setUserStatus(admin, next.id, "SUSPENDED", "Left the organisation");
    }
    const remaining = eligibleApprovers(db, "CONFIG_CHANGE").find((u) => u.id !== "u_sys")!;
    assert.throws(() => setUserStatus(admin, remaining.id, "SUSPENDED", "Left the organisation"), /at least 2/);
    const staffRole = db.roles.find((r) => r.status === "ACTIVE" && !db.config.workflows.find((w) => w.action === "CONFIG_CHANGE")!.steps.some((s) => s.approverRoles.includes(r.id)) && !r.permissions.includes("portal.access"))!;
    assert.throws(() => updateUser(admin, remaining.id, { name: remaining.name, email: remaining.email, roleId: staffRole.id, authProviders: remaining.authProviders }), /at least 2/);
    assert.equal(remaining.status, "ACTIVE");
  });
});

describe("TD-015 — borrower portal accounts", () => {
  it("links a new self-service user to a borrower through the portal role, one account per borrower", () => {
    const db = fixtureEmptyDb("2026-12-10");
    const admin = as(db, "u_sys");
    const borrowerId = verifiedBorrower(db, "ID-998877");
    const portalRole = db.roles.find((r) => r.status === "ACTIVE" && r.permissions.includes("portal.access"))!;
    const created = createUser(admin, { name: "Portal User", email: "portal.user@example.com", roleId: portalRole.id, borrowerId, authProviders: ["LOCAL"] });
    const user = db.users.find((u) => u.id === created.id)!;
    assert.equal(user.borrowerId, borrowerId);
    assert.ok(!eligibleApprovers(db, "CONFIG_CHANGE").includes(user));
    assert.throws(
      () => createUser(admin, { name: "Second", email: "second@example.com", roleId: portalRole.id, borrowerId, authProviders: ["LOCAL"] }),
      /already linked/,
    );
  });
});

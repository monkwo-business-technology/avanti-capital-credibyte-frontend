/**
 * Borrower self-service (PRD §2.3): a borrower sign-in acts only on its own record, can only hold self-service
 * permissions, and borrower-initiated payments wait for operations to confirm them.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fixtureDb, type FixtureProfile } from "../mock/testing-fixtures";
import * as cmd from "./commands";
import * as portal from "./portal";
import type { Db } from "./types";

function as(db: Db, userId: string) {
  const actor = db.users.find((u) => u.id === userId)!;
  return { db, actor, now: `${db.config.settings.businessDate}T10:00:00.000Z`, blocked: [] } as cmd.Ctx;
}

const db0 = fixtureDb();
const fresh = () => structuredClone(db0);
const ngozi = (db: Db) => db.borrowers.find((b) => b.id === db.users.find((u) => u.id === "u_brw_ngozi")!.borrowerId)!;
const asegLoan = (db: Db) => {
  const borrowerId = db.users.find((u) => u.id === "u_brw_aseg")!.borrowerId;
  return db.loans.find((l) => l.borrowerId === borrowerId && cmd.isServicing(l))!;
};

describe("Borrower self-service — sign-ins and permissions", () => {
  for (const profile of ["avanti", "demo-scenarios"] as FixtureProfile[]) {
    it(`seeds borrower sign-ins linked to existing borrowers (${profile})`, () => {
      const db = fixtureDb(profile);
      const users = db.users.filter((u) => u.borrowerId);
      assert.ok(users.length >= 2);
      for (const u of users) {
        assert.ok(db.borrowers.some((b) => b.id === u.borrowerId), `${u.id} is linked to a missing borrower`);
        assert.ok(cmd.hasPermission(db, u, "portal.access"));
      }
      assert.ok(asegLoan(db), "the business borrower sign-in has a loan in repayment");
    });
  }

  it("a borrower sign-in never holds staff permissions, even if its role is misconfigured", () => {
    const db = fresh();
    db.roles.find((r) => r.id === "role_borrower")!.permissions.push("applications.view", "repayments.post");
    const user = db.users.find((u) => u.id === "u_brw_ngozi")!;
    assert.equal(cmd.hasPermission(db, user, "applications.view"), false);
    assert.equal(cmd.hasPermission(db, user, "repayments.post"), false);
    const product = db.products.find((p) => p.status === "ACTIVE" && p.borrowerType === ngozi(db).type)!;
    assert.throws(() => cmd.createApplication(as(db, "u_brw_ngozi"), { borrowerId: ngozi(db).id, productId: product.id, amount: product.principalMin, tenure: product.tenureMin, purpose: "PERSONAL" }, false), /permission/);
  });

  it("a staff user without a borrower link cannot use the portal commands", () => {
    const db = fresh();
    assert.throws(() => portal.portalUploadDocument(as(db, "u_sys"), { typeCode: "ID_CARD", fileName: "x.pdf", size: 1 }), /not linked to a borrower/);
  });
});

describe("Borrower self-service — applications and documents", () => {
  it("applies for a loan on the borrower's own record and audits the borrower as the actor", () => {
    const db = fresh();
    const b = ngozi(db);
    const product = db.products.find((p) => p.status === "ACTIVE" && p.borrowerType === b.type)!;
    const r = portal.portalCreateApplication(as(db, "u_brw_ngozi"), { productId: product.id, amount: product.principalMin, tenure: product.tenureMin, purpose: "PERSONAL" }, true);
    const loan = db.loans.find((l) => l.id === r.id)!;
    assert.equal(loan.borrowerId, b.id);
    assert.equal(loan.status, "SUBMITTED");
    assert.equal(loan.createdById, "u_brw_ngozi");
    const entry = db.audit.find((a) => a.action === "APPLICATION_CREATED" && a.entityId === loan.id)!;
    assert.equal(entry.actorId, "u_brw_ngozi");
    assert.equal(entry.actorRole, "Borrower");
  });

  it("uploads a document to the borrower's own record; verification stays with staff", () => {
    const db = fresh();
    const b = ngozi(db);
    const before = b.documents.length;
    portal.portalUploadDocument(as(db, "u_brw_ngozi"), { typeCode: b.documents[0]?.typeCode ?? "ID_CARD", fileName: "payslip.pdf", size: 1024 });
    assert.equal(ngozi(db).documents.length, before + 1);
    const doc = ngozi(db).documents.at(-1)!;
    assert.throws(() => cmd.setDocumentStatus(as(db, "u_brw_ngozi"), b.id, doc.id, "VERIFIED"), /permission/);
  });

  it("cannot see or act on another borrower's loan", () => {
    const db = fresh();
    const other = asegLoan(db);
    assert.throws(() => portal.portalSubmitApplication(as(db, "u_brw_ngozi"), other.id), /Loan not found/);
    assert.throws(() => portal.initiateRepayment(as(db, "u_brw_ngozi"), other.id, { amount: 100, method: "BANK_TRANSFER", reference: "X-1" }), /Loan not found/);
  });
});

describe("Borrower self-service — initiated repayments", () => {
  it("records a pending instruction without touching balances; operations confirms and posts it", () => {
    const db = fresh();
    const loan = asegLoan(db);
    const repaymentsBefore = loan.repayments.length;
    const r = portal.initiateRepayment(as(db, "u_brw_aseg"), loan.id, { amount: 1_000_000, method: "BANK_TRANSFER", reference: "ASEG-TRF-001" });
    assert.equal(r.pending, true);
    assert.equal(loan.repayments.length, repaymentsBefore, "nothing is posted until operations confirms");
    assert.equal(loan.paymentInstructions![0].status, "PENDING");
    assert.ok(db.audit.some((a) => a.action === "REPAYMENT_INITIATED" && a.actorId === "u_brw_aseg"));

    assert.throws(() => portal.confirmPaymentInstruction(as(db, "u_brw_aseg"), loan.id, r.id!), /permission/);
    portal.confirmPaymentInstruction(as(db, "u_ops"), loan.id, r.id!);
    const p = loan.paymentInstructions![0];
    assert.equal(p.status, "CONFIRMED");
    const posted = loan.repayments.find((x) => x.id === p.repaymentId)!;
    assert.equal(posted.reference, "ASEG-TRF-001");
    assert.equal(posted.amount, 1_000_000);
    assert.equal(posted.status, "POSTED");
  });

  it("rejection needs a reason and posts nothing; a used reference cannot be reused", () => {
    const db = fresh();
    const loan = asegLoan(db);
    const r = portal.initiateRepayment(as(db, "u_brw_aseg"), loan.id, { amount: 500_000, method: "BANK_TRANSFER", reference: "ASEG-TRF-002" });
    assert.throws(() => portal.initiateRepayment(as(db, "u_brw_aseg"), loan.id, { amount: 500_000, method: "BANK_TRANSFER", reference: "aseg-trf-002" }), /already been used/);
    assert.throws(() => portal.rejectPaymentInstruction(as(db, "u_ops"), loan.id, r.id!, ""), /reason/);
    const before = loan.repayments.length;
    portal.rejectPaymentInstruction(as(db, "u_ops"), loan.id, r.id!, "Funds not received in the collection account");
    assert.equal(loan.paymentInstructions![0].status, "REJECTED");
    assert.equal(loan.repayments.length, before);
    assert.throws(() => portal.confirmPaymentInstruction(as(db, "u_ops"), loan.id, r.id!), /already rejected/);
  });

  it("refuses an unconfigured payment method and payments on loans not in repayment", () => {
    const db = fresh();
    const loan = asegLoan(db);
    assert.throws(() => portal.initiateRepayment(as(db, "u_brw_aseg"), loan.id, { amount: 100, method: "BITCOIN", reference: "R-9" }), /payment method/);
    const b = ngozi(db);
    const product = db.products.find((p) => p.status === "ACTIVE" && p.borrowerType === b.type)!;
    const draft = portal.portalCreateApplication(as(db, "u_brw_ngozi"), { productId: product.id, amount: product.principalMin, tenure: product.tenureMin, purpose: "PERSONAL" }, false);
    assert.throws(() => portal.initiateRepayment(as(db, "u_brw_ngozi"), draft.id!, { amount: 100, method: "BANK_TRANSFER", reference: "R-10" }), /in repayment/);
  });
});

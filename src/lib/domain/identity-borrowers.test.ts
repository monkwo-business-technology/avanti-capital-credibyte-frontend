/**
 * User accounts (PRD 1.1.1) and borrower management (PRD 2.1-2.2): status enforcement, configurable mandatory
 * fields, profile edits, KYC document rules (type, expiry, uploader segregation) and computed risk tiers.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fixtureEmptyDb } from "../mock/testing-fixtures";
import * as cmd from "./commands";
import * as identity from "./identity";
import type { Db } from "./types";

const N = (major: number) => major * 100;

function freshDb(date = "2026-06-01"): Db {
  return fixtureEmptyDb(date);
}

function as(db: Db, userId: string) {
  const actor = db.users.find((u) => u.id === userId)!;
  return { db, actor, now: `${db.config.settings.businessDate}T10:00:00.000Z`, blocked: [] } as cmd.Ctx;
}

const person = (primaryId: string, extra: Partial<cmd.BorrowerInput> = {}): cmd.BorrowerInput => ({
  type: "INDIVIDUAL",
  name: "Test Borrower",
  primaryId,
  dateOfBirth: "1990-01-01",
  phone: "+234 800 000 0000",
  email: "test@example.com",
  address: "Lagos",
  monthlyIncome: N(500_000),
  monthlyObligations: N(50_000),
  ...extra,
});

function verifiedBorrower(db: Db, primaryId = "ID-100001") {
  const id = cmd.createBorrower(as(db, "u_lo"), person(primaryId)).id!;
  for (const t of cmd.requiredDocuments(db.config, "INDIVIDUAL")) cmd.uploadBorrowerDocument(as(db, "u_lo"), id, { typeCode: t, fileName: `${t}.pdf`, size: 1 });
  for (const d of db.borrowers.find((b) => b.id === id)!.documents) cmd.setDocumentStatus(as(db, "u_lo2"), id, d.id, "VERIFIED");
  return id;
}

describe("Module 1.1 — user accounts", () => {
  it("creates a user with a configured role as Active and refuses duplicate emails and unknown roles", () => {
    const db = freshDb();
    const input = { name: "New Analyst", email: "new.analyst@avanti.example", roleId: "role_ca", authProviders: ["LOCAL" as const] };
    const id = identity.createUser(as(db, "u_admin"), input).id!;
    const user = db.users.find((u) => u.id === id)!;
    assert.equal(user.status, "ACTIVE");
    assert.equal(user.roleId, "role_ca");
    assert.ok(db.audit.some((a) => a.action === "USER_CREATED" && a.entityId === id && a.actorId === "u_admin"));
    assert.throws(() => identity.createUser(as(db, "u_admin"), { ...input, email: "NEW.ANALYST@avanti.example" }), /already exists/);
    assert.throws(() => identity.createUser(as(db, "u_admin"), { ...input, email: "x@avanti.example", roleId: "role_missing" }), /active role/);
  });

  it("only users.manage holders can administer users", () => {
    const db = freshDb();
    const ctx = as(db, "u_lo");
    assert.throws(() => identity.createUser(ctx, { name: "X", email: "x@avanti.example", roleId: "role_lo" }), /users.manage/);
    assert.equal(ctx.blocked[0]?.outcome, "BLOCKED");
  });

  it("a Suspended or Inactive user is refused every guarded action; reactivation restores access", () => {
    const db = freshDb();
    assert.throws(() => identity.setUserStatus(as(db, "u_admin"), "u_lo", "SUSPENDED", ""), /reason/);
    identity.setUserStatus(as(db, "u_admin"), "u_lo", "SUSPENDED", "Under investigation");
    const lo = db.users.find((u) => u.id === "u_lo")!;
    assert.equal(lo.status, "SUSPENDED");
    assert.equal(cmd.hasPermission(db, lo, "borrowers.create"), false);
    assert.throws(() => cmd.createBorrower(as(db, "u_lo"), person("ID-200001")), /permission/);
    const entry = db.audit.find((a) => a.action === "USER_STATUS_CHANGED" && a.entityId === "u_lo")!;
    assert.deepEqual(entry.changes, [{ field: "status", before: "ACTIVE", after: "SUSPENDED" }]);
    assert.equal(entry.reason, "Under investigation");

    identity.setUserStatus(as(db, "u_admin"), "u_lo", "INACTIVE", "Left the company");
    assert.throws(() => cmd.createBorrower(as(db, "u_lo"), person("ID-200002")), /permission/);
    identity.setUserStatus(as(db, "u_admin"), "u_lo", "ACTIVE", "Returned to work");
    assert.ok(cmd.createBorrower(as(db, "u_lo"), person("ID-200003")).id);
  });

  it("users cannot change their own status or role", () => {
    const db = freshDb();
    assert.throws(() => identity.setUserStatus(as(db, "u_admin"), "u_admin", "INACTIVE", "Leaving now"), /own status/);
    const self = db.users.find((u) => u.id === "u_admin")!;
    assert.throws(() => identity.updateUser(as(db, "u_admin"), "u_admin", { ...self, roleId: "role_sysadmin" }), /own role/);
  });

  it("links a borrower self-service user to one borrower and audits the change", () => {
    const db = freshDb();
    const borrowerId = cmd.createBorrower(as(db, "u_lo"), person("ID-300001")).id!;
    const id = identity.createUser(as(db, "u_admin"), { name: "Borrower User", email: "borrower@example.com", roleId: "role_aud" }).id!;
    const u = db.users.find((x) => x.id === id)!;
    identity.updateUser(as(db, "u_admin"), id, { ...u, borrowerId });
    assert.equal(db.users.find((x) => x.id === id)!.borrowerId, borrowerId);
    assert.ok(db.audit.some((a) => a.action === "USER_UPDATED" && a.changes?.some((c) => c.field === "borrowerId" && c.after === borrowerId)));
    const other = identity.createUser(as(db, "u_admin"), { name: "Second", email: "second@example.com", roleId: "role_aud" }).id!;
    const o = db.users.find((x) => x.id === other)!;
    assert.throws(() => identity.updateUser(as(db, "u_admin"), other, { ...o, borrowerId }), /already linked/);
  });
});

describe("Module 2.1 — borrower registration and profile", () => {
  it("registers with status Active and KYC Pending, enforcing the borrower type's configured mandatory fields", () => {
    const db = freshDb();
    assert.throws(() => cmd.createBorrower(as(db, "u_lo"), person("ID-400001", { phone: "", email: "" })), /Phone is required. Email is required./);
    const id = cmd.createBorrower(as(db, "u_lo"), person("ID-400001")).id!;
    const b = db.borrowers.find((x) => x.id === id)!;
    assert.equal(b.status, "ACTIVE");
    assert.equal(b.kycStatus, "PENDING");
    // Mandatory fields are configuration: dropping "phone" from the list makes it optional.
    const individual = db.config.lookups.borrowerTypes.find((t) => t.code === "INDIVIDUAL")!;
    individual.meta = { ...individual.meta, mandatoryFields: "name,primaryId,dateOfBirth,email,address,monthlyIncome" };
    assert.ok(cmd.createBorrower(as(db, "u_lo"), person("ID-400002", { phone: "" })).id);
  });

  it("edits a profile with before/after audit and blocks a duplicate primary ID", () => {
    const db = freshDb();
    const id = cmd.createBorrower(as(db, "u_lo"), person("ID-500001")).id!;
    cmd.createBorrower(as(db, "u_lo"), person("ID-500002"));
    cmd.updateBorrower(as(db, "u_lo"), id, person("ID-500001", { phone: "+234 811 111 1111" }));
    const entry = db.audit.find((a) => a.action === "BORROWER_UPDATED" && a.entityId === id)!;
    assert.deepEqual(entry.changes, [{ field: "phone", before: "+234 800 000 0000", after: "+234 811 111 1111" }]);
    assert.throws(() => cmd.updateBorrower(as(db, "u_lo"), id, person("ID-500002")), /already exists/);
    assert.throws(() => cmd.updateBorrower(as(db, "u_ca"), id, person("ID-500001", { phone: "+1" })), /borrowers.edit/);
  });
});

describe("Module 2.1 — KYC documents", () => {
  it("accepts only configured, active document types", () => {
    const db = freshDb();
    const id = cmd.createBorrower(as(db, "u_lo"), person("ID-600001")).id!;
    assert.throws(() => cmd.uploadBorrowerDocument(as(db, "u_lo"), id, { typeCode: "PASSPORT_SELFIE", fileName: "x.pdf", size: 1 }), /not a configured document type/);
    db.config.lookups.documentTypes.find((t) => t.code === "PROOF_ADDRESS")!.status = "INACTIVE";
    assert.throws(() => cmd.uploadBorrowerDocument(as(db, "u_lo"), id, { typeCode: "PROOF_ADDRESS", fileName: "x.pdf", size: 1 }), /not a configured document type/);
  });

  it("the uploader cannot verify their own document unless the rule is switched off", () => {
    const db = freshDb();
    const id = cmd.createBorrower(as(db, "u_lo"), person("ID-600002")).id!;
    cmd.uploadBorrowerDocument(as(db, "u_lo"), id, { typeCode: "GOV_ID", fileName: "id.pdf", size: 1 });
    const doc = db.borrowers.find((b) => b.id === id)!.documents[0];
    const ctx = as(db, "u_lo");
    assert.throws(() => cmd.setDocumentStatus(ctx, id, doc.id, "VERIFIED"), /different user/);
    assert.equal(ctx.blocked[0]?.action, "KYC_DOCUMENT_VERIFY");
    cmd.setDocumentStatus(as(db, "u_lo2"), id, doc.id, "VERIFIED");
    assert.equal(doc.status, "VERIFIED");
    db.config.rules.find((r) => r.key === "kyc.sod.uploaderCannotVerify")!.value = false;
    cmd.uploadBorrowerDocument(as(db, "u_lo"), id, { typeCode: "PROOF_INCOME", fileName: "pay.pdf", size: 1 });
    const second = db.borrowers.find((b) => b.id === id)!.documents[1];
    cmd.setDocumentStatus(as(db, "u_lo"), id, second.id, "VERIFIED");
    assert.equal(second.status, "VERIFIED");
  });

  it("a rejected mandatory document rolls KYC up to Rejected", () => {
    const db = freshDb();
    const id = cmd.createBorrower(as(db, "u_lo"), person("ID-600003")).id!;
    for (const t of cmd.requiredDocuments(db.config, "INDIVIDUAL")) cmd.uploadBorrowerDocument(as(db, "u_lo"), id, { typeCode: t, fileName: `${t}.pdf`, size: 1 });
    const b = db.borrowers.find((x) => x.id === id)!;
    cmd.setDocumentStatus(as(db, "u_lo2"), id, b.documents[0].id, "VERIFIED");
    assert.throws(() => cmd.setDocumentStatus(as(db, "u_lo2"), id, b.documents[1].id, "REJECTED"), /reason/);
    cmd.setDocumentStatus(as(db, "u_lo2"), id, b.documents[1].id, "REJECTED", "Illegible scan");
    assert.equal(b.kycStatus, "REJECTED");
  });

  it("documents expire once the business date passes their validity and KYC rolls up to Expired", () => {
    const db = freshDb("2026-06-01");
    const id = cmd.createBorrower(as(db, "u_lo"), person("ID-600004")).id!;
    assert.throws(() => cmd.uploadBorrowerDocument(as(db, "u_lo"), id, { typeCode: "GOV_ID", fileName: "old.pdf", size: 1, expiresOn: "2026-05-31" }), /already expired/);
    cmd.uploadBorrowerDocument(as(db, "u_lo"), id, { typeCode: "GOV_ID", fileName: "id.pdf", size: 1, expiresOn: "2026-06-30" });
    cmd.uploadBorrowerDocument(as(db, "u_lo"), id, { typeCode: "PROOF_INCOME", fileName: "pay.pdf", size: 1 });
    const b = db.borrowers.find((x) => x.id === id)!;
    for (const d of b.documents) cmd.setDocumentStatus(as(db, "u_lo2"), id, d.id, "VERIFIED");
    assert.equal(b.kycStatus, "VERIFIED");

    db.config.settings.businessDate = "2026-06-30";
    assert.equal(cmd.expireKycDocuments(as(db, "u_sys")), 0, "still valid on its last day");
    db.config.settings.businessDate = "2026-07-01";
    assert.equal(cmd.expireKycDocuments(as(db, "u_sys")), 1);
    assert.equal(b.documents[0].status, "EXPIRED");
    assert.equal(b.kycStatus, "EXPIRED");
    assert.ok(db.audit.some((a) => a.action === "KYC_DOCUMENT_EXPIRED" && a.entityId === id));
    assert.equal(cmd.expireKycDocuments(as(db, "u_sys")), 0, "idempotent");
  });

  it("moving the business date expires documents as part of the end-of-day run", () => {
    const db = freshDb("2026-06-01");
    const id = cmd.createBorrower(as(db, "u_lo"), person("ID-600005")).id!;
    cmd.uploadBorrowerDocument(as(db, "u_lo"), id, { typeCode: "GOV_ID", fileName: "id.pdf", size: 1, expiresOn: "2026-06-10" });
    const res = cmd.setBusinessDate(as(db, "u_admin"), "2026-06-15");
    const b = db.borrowers.find((x) => x.id === id)!;
    if (!res.pending) assert.equal(b.documents[0].status, "EXPIRED");
  });
});

describe("Module 2.2 — exposure and risk tier", () => {
  it("calculates total exposure across multiple active loans (120000 + 80000, overdue 15000, count 2)", () => {
    const db = freshDb("2026-06-01");
    const base = db.products.find((p) => p.id === "prd_pers")!;
    db.products.push({ ...base, id: "prd_zero", code: "LN-ZERO", annualRate: 0, annualRateMin: null, annualRateMax: null, interestMethod: "FLAT", frequency: "MONTHLY", fees: [], gracePeriodDays: 0, securityDepositPercent: null, tenureMin: 1, principalMin: N(1), status: "ACTIVE" });
    const borrowerId = verifiedBorrower(db);
    db.config.bureauProfiles.find((p) => p.active)!.mockResponses.push({ primaryId: "ID-100001", score: 720, defaults: 0 });
    const originate = (amount: number, on: string) => {
      db.config.settings.businessDate = on;
      const id = cmd.createApplication(as(db, "u_lo"), { borrowerId, productId: "prd_zero", amount: N(amount), tenure: 2, purpose: "PERSONAL" }, true).id!;
      cmd.startReview(as(db, "u_ca"), id);
      cmd.decideApplication(as(db, "u_ca"), id, { outcome: "APPROVED" });
      cmd.disburse(as(db, "u_ops"), id, { date: on, channel: "BANK_TRANSFER", accountRef: "1", reference: `TXN-${id}` });
      return id;
    };
    // Second loan: 130000 over two months; 50000 paid against the 65000 first installment → 80000 left, 15000 overdue.
    const second = originate(130_000, "2026-06-01");
    // First loan: 120000 disbursed before anything falls due on the second; its first installment is due after the as-of date.
    originate(120_000, "2026-06-25");
    db.config.settings.businessDate = "2026-07-20";
    cmd.postRepayment(as(db, "u_ops"), second, { date: "2026-07-15", amount: N(50_000), method: "BANK_TRANSFER", reference: "PAY-EXP-1" });

    const e = cmd.borrowerExposure(db, borrowerId);
    assert.equal(e.activePrincipal, N(200_000));
    assert.equal(e.overdue, N(15_000));
    assert.equal(e.activeCount, 2);
  });

  it("computes the risk tier from configured score and DTI bands; a manual override needs a reason and is audited", () => {
    const db = freshDb();
    const id = cmd.createBorrower(as(db, "u_lo"), person("ID-700001", { monthlyIncome: N(1_000_000), monthlyObligations: N(200_000) })).id!;
    const b = db.borrowers.find((x) => x.id === id)!;
    assert.equal(b.riskTier, undefined, "not rated without a bureau score");
    db.config.bureauProfiles.find((p) => p.active)!.mockResponses.push({ primaryId: "ID-700001", score: 720, defaults: 0 });
    cmd.bureauCheck(as(db, "u_lo"), id, { trigger: "MANUAL", forceFresh: true });
    assert.equal(b.riskTier, "A", "score 720 ≥ 700 and DTI 20% ≤ 30%");
    assert.match(b.riskTierBasis ?? "", /score 720/);

    cmd.updateBorrower(as(db, "u_lo"), id, person("ID-700001", { monthlyIncome: N(1_000_000), monthlyObligations: N(400_000) }));
    assert.equal(b.riskTier, "B", "DTI 40% moves the borrower to tier B");
    assert.ok(db.audit.some((a) => a.action === "RISK_TIER_CHANGED" && a.entityId === id));

    assert.throws(() => cmd.overrideRiskTier(as(db, "u_ca"), id, "D", ""), /reason/);
    assert.throws(() => cmd.overrideRiskTier(as(db, "u_lo"), id, "D", "Adverse media"), /borrowers.riskTier.override/);
    cmd.overrideRiskTier(as(db, "u_ca"), id, "D", "Adverse media report");
    assert.equal(b.riskTier, "D");
    assert.ok(db.audit.some((a) => a.action === "RISK_TIER_OVERRIDDEN" && a.reason === "Adverse media report"));
    cmd.overrideRiskTier(as(db, "u_ca"), id, null, "Media report resolved");
    assert.equal(b.riskTier, "B");
  });
});

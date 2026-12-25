/**
 * Notification points (TD-005): each change raises its message once, on the right channels, to the right people,
 * with every placeholder filled in; and the seeded templates match the event catalogue.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { seedNotificationTemplates } from "../mock/seed-config";
import { fixtureDb } from "../mock/testing-fixtures";
import { activeSchedule } from "./commands";
import { notificationEvent, notificationEvents } from "./notification-events";
import { deriveNotifications, inboxPermission, type OutboxMessage } from "./notifications";
import type { Db, Investment, Investor, Loan, User } from "./types";

const BORROWER_EMAIL = "borrower@example.com";
const BORROWER_PHONE = "+2348000000001";
const INVESTOR_EMAIL = "investor@example.com";
const INVESTOR_PHONE = "+2348000000002";

/** A seeded database with a disbursed loan whose borrower has contact details and whose officer is u_lo. */
function fixture() {
  const before = fixtureDb();
  const loan = before.loans.find((l) => l.disbursement && activeSchedule(l) && (activeSchedule(l)?.version ?? 0) >= 1)!;
  assert.ok(loan, "fixture has a disbursed loan");
  const borrower = before.borrowers.find((b) => b.id === loan.borrowerId)!;
  borrower.email = BORROWER_EMAIL;
  borrower.phone = BORROWER_PHONE;
  borrower.accountOfficerId = "u_lo";
  loan.accountOfficerId = "u_lo";
  return { before, loan, borrower };
}

const next = (db: Db) => structuredClone(db);
const loanIn = (db: Db, id: string) => db.loans.find((l) => l.id === id)! as Loan;
const user = (db: Db, id: string) => db.users.find((u) => u.id === id)!;

/** Messages for one event as sorted "CHANNEL AUDIENCE recipient" rows; asserts they are fully rendered. */
function rows(msgs: OutboxMessage[], event: string): string[] {
  const own = msgs.filter((m) => m.event === event);
  for (const m of own) {
    assert.doesNotMatch(`${m.subject} ${m.body}`, /\{\{/, `${event} ${m.channel}: placeholders rendered`);
    assert.ok(m.body.trim().length > 0, `${event} ${m.channel}: body is not empty`);
    if (m.channel === "EMAIL") assert.ok(m.html, `${event}: e-mail has HTML`);
  }
  return own.map((m) => `${m.channel} ${m.audience} ${m.recipient}`).sort();
}

const borrowerRows = (channels: ("EMAIL" | "SMS")[]) => channels.map((c) => `${c} BORROWER ${c === "EMAIL" ? BORROWER_EMAIL : BORROWER_PHONE}`);
const staffRows = (users: User[], channels: ("EMAIL" | "IN_APP")[]) => users.flatMap((u) => channels.map((c) => `${c} STAFF ${c === "EMAIL" ? u.email : u.id}`));

/** Active staff whose active role holds `permission` (and, for in-app messages, may read the inbox). */
function holders(db: Db, permission: string): User[] {
  const has = (u: User, p: string) => !!db.roles.find((r) => r.id === u.roleId && r.status === "ACTIVE")?.permissions.includes(p);
  return db.users.filter((u) => u.status === "ACTIVE" && !u.borrowerId && has(u, permission) && has(u, inboxPermission));
}

const unique = (users: User[]) => [...new Map(users.map((u) => [u.id, u])).values()];
const same = (actual: string[], expected: string[]) => assert.deepEqual(actual, [...new Set(expected)].sort());

describe("Notification points: applications and KYC", () => {
  it("a submitted application acknowledges the borrower and alerts reviewers and the account officer", () => {
    const { before, loan } = fixture();
    const b = loanIn(before, loan.id);
    b.status = "DRAFT";
    b.submittedAt = undefined;
    const after = next(before);
    Object.assign(loanIn(after, loan.id), { status: "SUBMITTED", submittedAt: "2026-01-05T10:00:00.000Z" });
    const msgs = deriveNotifications(before, after);
    const staff = unique([...holders(after, "applications.review"), user(after, "u_lo")]);
    same(rows(msgs, "application.submitted"), [...borrowerRows(["EMAIL"]), ...staffRows(staff, ["EMAIL", "IN_APP"])]);
    assert.ok(msgs.find((m) => m.event === "application.submitted" && m.audience === "BORROWER")!.subject.includes(loan.ref));
  });

  it("an uploaded document asks KYC verifiers (never the uploader) in-app", () => {
    const { before, borrower } = fixture();
    const after = next(before);
    after.borrowers.find((b) => b.id === borrower.id)!.documents.push({ id: "doc_new", typeCode: after.config.lookups.documentTypes[0].code, fileName: "id.pdf", size: 100, status: "PENDING", uploadedAt: "t", uploadedBy: "Tunde Bakare", uploadedById: "u_lo" });
    const verifiers = holders(after, "borrowers.kyc.verify").filter((u) => u.id !== "u_lo");
    assert.ok(verifiers.length > 0);
    same(rows(deriveNotifications(before, after), "kyc.documentUploaded"), staffRows(verifiers, ["IN_APP"]));
  });

  it("a rejected document tells the borrower why (e-mail + SMS) and the officer in-app", () => {
    const { before, borrower } = fixture();
    const b = before.borrowers.find((x) => x.id === borrower.id)!;
    b.documents.push({ id: "doc_r", typeCode: before.config.lookups.documentTypes[0].code, fileName: "id.pdf", size: 100, status: "PENDING", uploadedAt: "t", uploadedBy: "x" });
    const after = next(before);
    Object.assign(after.borrowers.find((x) => x.id === borrower.id)!.documents.find((d) => d.id === "doc_r")!, { status: "REJECTED", note: "The scan is unreadable" });
    const msgs = deriveNotifications(before, after);
    same(rows(msgs, "kyc.documentRejected"), [...borrowerRows(["EMAIL", "SMS"]), ...staffRows([user(after, "u_lo")], ["IN_APP"])]);
    assert.ok(msgs.filter((m) => m.event === "kyc.documentRejected").every((m) => m.body.includes("The scan is unreadable")));
  });

  it("documents expiring together send one notice per borrower listing them", () => {
    const { before, borrower } = fixture();
    const b = before.borrowers.find((x) => x.id === borrower.id)!;
    const [t1, t2] = before.config.lookups.documentTypes;
    b.documents.push({ id: "doc_e1", typeCode: t1.code, fileName: "a.pdf", size: 1, status: "VERIFIED", uploadedAt: "t", uploadedBy: "x", expiresOn: "2026-01-01" });
    b.documents.push({ id: "doc_e2", typeCode: t2.code, fileName: "b.pdf", size: 1, status: "VERIFIED", uploadedAt: "t", uploadedBy: "x", expiresOn: "2026-01-01" });
    const after = next(before);
    for (const d of after.borrowers.find((x) => x.id === borrower.id)!.documents.filter((x) => x.id.startsWith("doc_e"))) d.status = "EXPIRED";
    const msgs = deriveNotifications(before, after);
    same(rows(msgs, "kyc.documentExpired"), [...borrowerRows(["EMAIL", "SMS"]), ...staffRows([user(after, "u_lo")], ["IN_APP"])]);
    const email = msgs.find((m) => m.event === "kyc.documentExpired" && m.channel === "EMAIL")!;
    assert.ok(email.body.includes(t1.label) && email.body.includes(t2.label));
  });

  it("KYC becoming verified tells the borrower by e-mail and the officer in-app", () => {
    const { before, borrower } = fixture();
    before.borrowers.find((x) => x.id === borrower.id)!.kycStatus = "PENDING";
    const after = next(before);
    after.borrowers.find((x) => x.id === borrower.id)!.kycStatus = "VERIFIED";
    same(rows(deriveNotifications(before, after), "kyc.verified"), [...borrowerRows(["EMAIL"]), ...staffRows([user(after, "u_lo")], ["IN_APP"])]);
  });
});

describe("Notification points: approvals", () => {
  it("a final decision tells the maker the outcome and note, by e-mail and in-app", () => {
    const before = fixtureDb();
    const loan = before.loans[0];
    before.requests.push({ id: "req_d", action: "WRITE_OFF", steps: [], entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Write off ${loan.ref}`, payload: {}, makerId: "u_col", makerName: "Zainab Bello", createdAt: "t", status: "PENDING" });
    const after = next(before);
    Object.assign(after.requests.find((r) => r.id === "req_d")!, { status: "REJECTED", checkerId: "u_ops", checkerName: "Emeka Nwosu", decidedAt: "t", decisionNote: "Recovery still likely" });
    const msgs = deriveNotifications(before, after);
    same(rows(msgs, "approval.decided"), staffRows([user(after, "u_col")], ["EMAIL", "IN_APP"]));
    assert.ok(msgs.filter((m) => m.event === "approval.decided").every((m) => /rejected/.test(m.subject) && m.body.includes("Recovery still likely") && m.body.includes("Emeka Nwosu")));
    // Deciding again (no change) sends nothing more.
    assert.equal(deriveNotifications(after, next(after)).filter((m) => m.event === "approval.decided").length, 0);
  });
});

describe("Notification points: servicing and collections", () => {
  it("a newly assessed late penalty notifies the borrower by e-mail and SMS", () => {
    const { before, loan } = fixture();
    const plan = activeSchedule(loanIn(before, loan.id))!.installments[0];
    Object.assign(plan, { penalty: 0, penaltyAssessedOn: undefined });
    const after = next(before);
    Object.assign(activeSchedule(loanIn(after, loan.id))!.installments[0], { penalty: 1_500_00, penaltyAssessedOn: "2026-01-05" });
    const msgs = deriveNotifications(before, after);
    same(rows(msgs, "penalty.assessed"), borrowerRows(["EMAIL", "SMS"]));
    assert.ok(msgs.find((m) => m.event === "penalty.assessed" && m.channel === "EMAIL")!.body.includes("1,500"));
  });

  it("a new promise to pay is confirmed to the borrower; a kept promise tells the officer in-app", () => {
    const { before, loan } = fixture();
    loanIn(before, loan.id).promises = [{ id: "pt_old", amount: 100_00, promiseDate: "2026-01-04", status: "OPEN", createdAt: "t", createdBy: "c" }];
    const after = next(before);
    const a = loanIn(after, loan.id);
    a.promises[0].status = "KEPT";
    a.promises.unshift({ id: "pt_new", amount: 200_00, promiseDate: "2026-01-20", status: "OPEN", createdAt: "t", createdBy: "c" });
    const msgs = deriveNotifications(before, after);
    same(rows(msgs, "promise.recorded"), borrowerRows(["EMAIL", "SMS"]));
    assert.ok(msgs.find((m) => m.event === "promise.recorded" && m.channel === "SMS")!.body.includes("2026-01-20"));
    same(rows(msgs, "promise.kept"), staffRows([user(after, "u_lo")], ["IN_APP"]));
  });

  it("a restructure (new schedule version) notifies the borrower by e-mail and the officer in-app", () => {
    const { before, loan } = fixture();
    const after = next(before);
    const a = loanIn(after, loan.id);
    const prior = activeSchedule(a)!;
    a.schedules.push({ ...prior, version: Math.max(2, prior.version + 1), reason: "Restructure: hardship", tenure: 18, annualRate: 20, startDate: "2026-01-05" });
    a.status = "RESTRUCTURED";
    const msgs = deriveNotifications(before, after);
    same(rows(msgs, "loan.restructured"), [...borrowerRows(["EMAIL"]), ...staffRows([user(after, "u_lo")], ["IN_APP"])]);
    assert.ok(msgs.find((m) => m.event === "loan.restructured" && m.channel === "EMAIL")!.body.includes("18 installments at 20%"));
  });

  it("a write-off alerts the officer and collections staff by e-mail and in-app", () => {
    const { before, loan } = fixture();
    const after = next(before);
    Object.assign(loanIn(after, loan.id), { status: "WRITTEN_OFF", writeOff: { by: "ops", at: "t", reason: "Borrower deceased", principal: 10_000_00, interest: 0, penalty: 0 } });
    const msgs = deriveNotifications(before, after);
    same(rows(msgs, "loan.writtenOff"), staffRows(unique([user(after, "u_lo"), ...holders(after, "collections.manage")]), ["EMAIL", "IN_APP"]));
    assert.ok(!msgs.some((m) => m.event === "loan.writtenOff" && m.audience === "BORROWER"));
  });

  it("an escalation alerts collections staff and the officer, with the level label", () => {
    const { before, loan } = fixture();
    const after = next(before);
    const level = after.config.lookups.escalationLevels[0];
    loanIn(after, loan.id).escalations = [{ id: "esc_1", level: level.code, reason: "No response for 30 days", at: "t", by: "Zainab Bello" }];
    const msgs = deriveNotifications(before, after);
    same(rows(msgs, "loan.escalated"), staffRows(unique([...holders(after, "collections.manage"), user(after, "u_lo")]), ["EMAIL", "IN_APP"]));
    assert.ok(msgs.filter((m) => m.event === "loan.escalated").every((m) => `${m.subject} ${m.body}`.includes(level.label)));
  });

  it("a payment the borrower reports alerts repayment posters by e-mail and in-app", () => {
    const { before, loan } = fixture();
    const after = next(before);
    loanIn(after, loan.id).paymentInstructions = [{ id: "pi_new", reference: "BRW-9", date: "2026-01-05", amount: 50_000_00, method: "BANK_TRANSFER", status: "PENDING", initiatedBy: "b", initiatedById: "u_b", initiatedAt: "t" }];
    const msgs = deriveNotifications(before, after);
    same(rows(msgs, "payment.reported"), staffRows(holders(after, "repayments.post"), ["EMAIL", "IN_APP"]));
    assert.ok(msgs.filter((m) => m.event === "payment.reported").every((m) => m.body.includes("BRW-9")));
  });

  it("a refunded or applied security deposit is confirmed to the borrower by e-mail", () => {
    for (const status of ["REFUNDED", "APPLIED"] as const) {
      const { before, loan } = fixture();
      loanIn(before, loan.id).securityDeposit = { amount: 20_000_00, status: "HELD", heldSince: "2025-06-01" };
      const after = next(before);
      Object.assign(loanIn(after, loan.id).securityDeposit!, { status, settledAt: "2026-01-05T10:00:00.000Z", settledBy: "ops" });
      const event = status === "REFUNDED" ? "securityDeposit.refunded" : "securityDeposit.applied";
      same(rows(deriveNotifications(before, after), event), borrowerRows(["EMAIL"]));
    }
  });
});

describe("Notification points: investments (investor as customer)", () => {
  const investor: Investor = { id: "inv_t", ref: "INV-T", type: "INDIVIDUAL", name: "Ngozi Investor", email: INVESTOR_EMAIL, phone: INVESTOR_PHONE, status: "ACTIVE", createdAt: "t", createdBy: "x" };
  const investment = (over: Partial<Investment> = {}): Investment => ({
    id: "ivt_t",
    ref: "IVT-2026-T",
    investorId: investor.id,
    amount: 1_000_000_00,
    effectiveDate: "2026-01-05",
    tenor: { value: 12, unit: "MONTHS" },
    tenorMonths: 12,
    annualRate: 18,
    maturityDate: "2027-01-05",
    payoutFrequency: "MONTHLY",
    monthlyInterest: 15_000_00,
    payouts: [
      { no: 1, dueDate: "2026-02-05", interest: 15_000_00, principal: 0 },
      { no: 2, dueDate: "2026-03-05", interest: 15_000_00, principal: 0 },
    ],
    status: "ACTIVE",
    createdAt: "t",
    createdBy: "x",
    ...over,
  });
  const investorRows = (channels: ("EMAIL" | "SMS")[]) => channels.map((c) => `${c} BORROWER ${c === "EMAIL" ? INVESTOR_EMAIL : INVESTOR_PHONE}`);
  const base = () => {
    const db = fixtureDb();
    db.investors.push(investor);
    return db;
  };

  it("an investment becoming active is confirmed to the investor by e-mail and SMS", () => {
    const before = base();
    before.investments.push(investment({ status: "PENDING_APPROVAL" }));
    const after = next(before);
    after.investments.find((i) => i.id === "ivt_t")!.status = "ACTIVE";
    same(rows(deriveNotifications(before, after), "investment.booked"), investorRows(["EMAIL", "SMS"]));
  });

  it("a recorded payout notifies the investor with the net amount and reference", () => {
    const before = base();
    before.investments.push(investment());
    const after = next(before);
    Object.assign(after.investments.find((i) => i.id === "ivt_t")!.payouts[0], { paidAt: "2026-02-05", reference: "PO-1", paidBy: "ops", withholdingTax: 1_500_00 });
    const msgs = deriveNotifications(before, after);
    same(rows(msgs, "investment.payout"), investorRows(["EMAIL", "SMS"]));
    const email = msgs.find((m) => m.event === "investment.payout" && m.channel === "EMAIL")!;
    assert.ok(email.body.includes("PO-1") && email.body.includes("13,500"));
  });

  it("payouts marked paid by a migration are not announced, nor are imported investments", () => {
    const before = base();
    before.investments.push(investment());
    const after = next(before);
    after.investments.find((i) => i.id === "ivt_t")!.payouts[0].paidAt = "2026-02-05";
    after.audit.push({ id: "aud_mig", at: "t", actorId: "u_sys", actorName: "x", actorRole: "x", action: "INVESTMENT_MIGRATED_PAYOUTS", entityType: "Investment", entityId: "ivt_t", summary: "x", outcome: "SUCCESS" });
    after.investments.push(investment({ id: "ivt_m", ref: "IVT-M", migration: { source: "register", sourceRow: "1", importedAt: "t" } }));
    assert.deepEqual(deriveNotifications(before, after).filter((m) => m.event.startsWith("investment.")), []);
  });

  it("liquidation and rollover notify the investor by e-mail", () => {
    const before = base();
    before.investments.push(investment(), investment({ id: "ivt_r", ref: "IVT-R" }));
    const after = next(before);
    Object.assign(after.investments.find((i) => i.id === "ivt_t")!, { status: "LIQUIDATED", liquidation: { date: "2026-01-05", reason: "Investor needs funds", accruedInterest: 0, penalty: 0, payout: 1_000_000_00, by: "ops", at: "t" } });
    after.investments.find((i) => i.id === "ivt_r")!.status = "ROLLED_OVER";
    after.investments.unshift(investment({ id: "ivt_r2", ref: "IVT-R2", rolledFromId: "ivt_r", effectiveDate: "2027-01-05", maturityDate: "2028-01-05" }));
    const msgs = deriveNotifications(before, after);
    same(rows(msgs, "investment.liquidated"), investorRows(["EMAIL"]));
    same(rows(msgs, "investment.rolledOver"), investorRows(["EMAIL"]));
    assert.ok(msgs.find((m) => m.event === "investment.rolledOver")!.body.includes("IVT-R2"));
    // The successor booked by the rollover is covered by the rollover notice.
    assert.equal(msgs.filter((m) => m.event === "investment.booked").length, 0);
  });
});

describe("Notification points: accounts and bureau", () => {
  it("a deactivated user is told by e-mail; a role change by e-mail and in-app", () => {
    const before = fixtureDb();
    const after = next(before);
    user(after, "u_aud").status = "INACTIVE";
    user(after, "u_lo2").roleId = "role_col";
    const msgs = deriveNotifications(before, after);
    same(rows(msgs, "user.deactivated"), [`EMAIL STAFF ${user(after, "u_aud").email}`]);
    same(rows(msgs, "user.roleChanged"), staffRows([user(after, "u_lo2")], ["EMAIL", "IN_APP"]));
    assert.ok(msgs.find((m) => m.event === "user.roleChanged" && m.channel === "IN_APP")!.subject.includes("Collections Officer"));
    assert.ok(msgs.find((m) => m.event === "user.roleChanged" && m.channel === "EMAIL")!.body.includes("Collections Officer"));
  });

  it("an unavailable bureau report alerts the requester and the account officer in-app", () => {
    const { before, borrower } = fixture();
    const after = next(before);
    after.bureauReports.unshift({ id: "cbr_x", borrowerId: borrower.id, profileId: "p", bureauName: "Test Bureau", trigger: "MANUAL", initiatedBy: "Ibrahim Musa", inquiredAt: "t", status: "UNAVAILABLE", summary: { reason: "Connector unavailable" } });
    after.audit.push({ id: "aud_cbr", at: "t", actorId: "u_ca", actorName: "Ibrahim Musa", actorRole: "x", action: "BUREAU_INQUIRY_UNAVAILABLE", entityType: "Borrower", entityId: borrower.id, summary: "x", outcome: "SUCCESS" });
    const msgs = deriveNotifications(before, after);
    same(rows(msgs, "bureau.unavailable"), staffRows([user(after, "u_ca"), user(after, "u_lo")], ["IN_APP"]));
    assert.ok(msgs.find((m) => m.event === "bureau.unavailable")!.body.includes("Connector unavailable"));
  });
});

describe("Seeded templates and the event catalogue", () => {
  const templates = seedNotificationTemplates();

  it("every seeded template is for a catalogued event and audience and uses only that event's placeholders", () => {
    for (const t of templates) {
      const def = notificationEvent(t.event);
      assert.ok(def, `${t.event} is catalogued`);
      assert.ok(def.audiences.includes(t.audience), `${t.event} is sent to ${t.audience}`);
      for (const [, name] of `${t.subject} ${t.body}`.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)) {
        assert.ok(def.placeholders.includes(name), `${t.event} ${t.channel} ${t.audience}: {{${name}}} is listed`);
      }
      if (t.channel === "IN_APP") assert.equal(t.audience, "STAFF", `${t.event}: in-app messages are for staff`);
      if (t.channel === "EMAIL") assert.ok(t.subject.trim(), `${t.event}: e-mail has a subject`);
    }
  });

  it("every catalogued event has at least one seeded template, and every event the rules raise is catalogued", () => {
    for (const e of notificationEvents) assert.ok(templates.some((t) => t.event === e.event), `${e.event} has a template`);
    const source = readFileSync(new URL("./notifications.ts", import.meta.url), "utf8");
    const raised = [...source.matchAll(/"([a-z]+\.[A-Za-z]+)"/g)].map((m) => m[1]).filter((name) => /^(application|kyc|approval|loan|repayment|payment|promise|penalty|securityDeposit|investment|user|bureau)\./.test(name));
    assert.ok(raised.length > 20);
    for (const event of raised) assert.ok(notificationEvent(event), `${event} is catalogued`);
  });

  it("security notice templates carry no links", () => {
    for (const t of templates.filter((x) => x.event.startsWith("password.") || x.event.startsWith("mfa."))) assert.doesNotMatch(t.body, /https?:|\{\{\s*\w*(url|token|code)\w*\s*\}\}/i);
  });
});

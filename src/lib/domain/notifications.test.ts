/**
 * Notifications (TD-005): template rendering, which changes raise which messages, who receives them, and
 * template administration.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fixtureDb } from "../mock/testing-fixtures";
import * as cmd from "./commands";
import { deriveNotifications, renderTemplate } from "./notifications";
import type { Db, Loan } from "./types";

function as(db: Db, userId: string) {
  const actor = db.users.find((u) => u.id === userId)!;
  return { db, actor, now: `${db.config.settings.businessDate}T10:00:00.000Z`, blocked: [] } as cmd.Ctx;
}

/** A seeded database where the first loan's borrower has contact details and an account officer. */
function fixture() {
  const before = fixtureDb();
  const loan = before.loans.find((l) => l.status === "UNDER_REVIEW") ?? before.loans[0];
  const borrower = before.borrowers.find((b) => b.id === loan.borrowerId)!;
  borrower.email = "borrower@example.com";
  borrower.phone = "+2348000000001";
  loan.accountOfficerId = "u_lo";
  return { before, loan };
}

const next = (db: Db) => structuredClone(db);
const loanIn = (db: Db, id: string) => db.loans.find((l) => l.id === id)! as Loan;

describe("Template rendering", () => {
  it("fills placeholders and leaves unknown ones empty", () => {
    assert.equal(renderTemplate("Hi {{ name }}, loan {{loanRef}}{{missing}}.", { name: "Ada", loanRef: "LN-1" }), "Hi Ada, loan LN-1.");
  });
});

describe("Deriving notifications from a change", () => {
  it("loan approval notifies the borrower (e-mail + SMS) and the account officer, with values filled in", () => {
    const { before, loan } = fixture();
    const after = next(before);
    loanIn(after, loan.id).status = "APPROVED";
    const msgs = deriveNotifications(before, after).filter((m) => m.event === "loan.approved");
    const borrower = msgs.filter((m) => m.audience === "BORROWER");
    assert.deepEqual(borrower.map((m) => m.channel).sort(), ["EMAIL", "SMS"]);
    assert.ok(borrower.find((m) => m.channel === "EMAIL")!.subject.includes(loan.ref));
    assert.ok(!/\{\{/.test(borrower[0].body), "placeholders are all rendered");
    const officer = after.users.find((u) => u.id === "u_lo")!;
    assert.ok(msgs.some((m) => m.audience === "STAFF" && m.recipient === officer.email));
  });

  it("does not notify when nothing relevant changed", () => {
    const { before } = fixture();
    assert.deepEqual(deriveNotifications(before, next(before)), []);
  });

  it("a disabled template is not sent", () => {
    const { before, loan } = fixture();
    for (const t of before.config.notificationTemplates!) if (t.event === "loan.approved") t.enabled = false;
    const after = next(before);
    loanIn(after, loan.id).status = "APPROVED";
    assert.equal(deriveNotifications(before, after).filter((m) => m.event === "loan.approved").length, 0);
  });

  it("a new approval request notifies the current step's approvers, never the maker", () => {
    const before = fixtureDb();
    const after = next(before);
    const loan = after.loans[0];
    const step = { id: "s1", name: "Head of Credit", status: "current" as const, mode: "any" as const, approverRoles: ["role_hoc"], slaHours: 24, decisions: [], dueAt: "2026-12-04T10:00:00.000Z" };
    after.requests.push({ id: "req_new", action: "LOAN_APPROVAL", steps: [step], entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Approve ${loan.ref}`, payload: {}, makerId: "u_hoc", makerName: "Maker", createdAt: "2026-12-03T10:00:00.000Z", status: "PENDING" });
    const msgs = deriveNotifications(before, after).filter((m) => m.event === "approval.pending");
    const hocUsers = after.users.filter((u) => u.roleId === "role_hoc" && u.status === "ACTIVE" && u.id !== "u_hoc");
    assert.deepEqual(msgs.map((m) => m.recipient).sort(), hocUsers.map((u) => u.email).filter(Boolean).sort());
    assert.ok(!msgs.some((m) => m.recipient === after.users.find((u) => u.id === "u_hoc")?.email));
  });

  it("a loan falling into arrears notifies the borrower and collections staff", () => {
    const { before, loan } = fixture();
    const after = next(before);
    loanIn(after, loan.id).status = "IN_ARREARS";
    const msgs = deriveNotifications(before, after).filter((m) => m.event === "loan.inArrears");
    assert.ok(msgs.some((m) => m.audience === "BORROWER"));
    const collectors = after.users.filter((u) => after.roles.find((r) => r.id === u.roleId)?.permissions.includes("collections.manage") && !u.borrowerId && u.status === "ACTIVE");
    assert.ok(collectors.length > 0 && collectors.every((u) => !u.email || msgs.some((m) => m.recipient === u.email)));
  });

  it("posted and reversed repayments, confirmed payment instructions and broken promises notify the borrower", () => {
    const { before, loan } = fixture();
    const b = loanIn(before, loan.id);
    b.repayments = [{ id: "rp1", reference: "PAY-1", date: "2026-12-01", amount: 500_00, method: "BANK_TRANSFER", kind: "REGULAR", scheduleVersion: 1, status: "POSTED", allocation: { penalty: 0, fee: 0, interest: 0, principal: 500_00, advance: 0 }, postedBy: "x", postedAt: "t" }];
    b.paymentInstructions = [{ id: "pi1", reference: "BRW-1", date: "2026-12-01", amount: 100_00, method: "BANK_TRANSFER", status: "PENDING", initiatedBy: "b", initiatedById: "u", initiatedAt: "t" }];
    b.promises = [{ id: "pt1", amount: 200_00, promiseDate: "2026-11-30", status: "OPEN", createdAt: "t", createdBy: "c" }];
    const after = next(before);
    const a = loanIn(after, loan.id);
    a.repayments[0].status = "REVERSED";
    a.repayments[0].reversal = { by: "ops", at: "t", reason: "Bounced" };
    a.repayments.push({ ...a.repayments[0], id: "rp2", reference: "PAY-2", status: "POSTED", reversal: undefined });
    a.paymentInstructions![0].status = "CONFIRMED";
    a.promises[0].status = "BROKEN";
    const events = new Set(deriveNotifications(before, after).filter((m) => m.audience === "BORROWER").map((m) => m.event));
    for (const e of ["repayment.reversed", "repayment.posted", "payment.confirmed", "promise.broken"]) assert.ok(events.has(e), e);
  });

  it("a new user gets a welcome message that never contains credentials", () => {
    const before = fixtureDb();
    const after = next(before);
    after.users.push({ id: "u_new", name: "New Person", email: "new@example.com", roleId: "role_lo", status: "ACTIVE" });
    const msgs = deriveNotifications(before, after).filter((m) => m.event === "user.created");
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].recipient, "new@example.com");
    assert.doesNotMatch(msgs[0].body, /password/i);
  });
});

describe("Template administration", () => {
  it("validates event, audience and placeholders, then saves with an audit entry (or queues it under CONFIG_CHANGE)", () => {
    const db = fixtureDb();
    const admin = as(db, "u_admin");
    assert.throws(() => cmd.saveNotificationTemplate(admin, { event: "nope", channel: "EMAIL", audience: "STAFF", enabled: true, subject: "s", body: "b" }), /Unknown notification event/);
    assert.throws(() => cmd.saveNotificationTemplate(admin, { event: "loan.closed", channel: "EMAIL", audience: "STAFF", enabled: true, subject: "s", body: "b" }), /not sent to staff/);
    assert.throws(() => cmd.saveNotificationTemplate(admin, { event: "loan.closed", channel: "EMAIL", audience: "BORROWER", enabled: true, subject: "s", body: "{{secret}}" }), /Unknown placeholder/);
    const res = cmd.saveNotificationTemplate(admin, { event: "loan.closed", channel: "SMS", audience: "BORROWER", enabled: true, subject: "", body: "{{institution}}: loan {{loanRef}} closed." });
    if (res.pending) {
      const req = db.requests.find((r) => r.status === "PENDING" && r.entityId === "notification:loan.closed:SMS:BORROWER")!;
      cmd.decideRequest(as(db, "u_admin2"), req.id, "approved");
    }
    assert.ok(db.config.notificationTemplates!.some((t) => t.event === "loan.closed" && t.channel === "SMS"));
    assert.ok(db.audit.some((a) => a.action === "CONFIG_CHANGED" && a.entityId === "notificationTemplates"));
  });

  it("non-administrators cannot change templates", () => {
    const db = fixtureDb();
    assert.throws(() => cmd.saveNotificationTemplate(as(db, "u_lo"), { event: "loan.closed", channel: "EMAIL", audience: "BORROWER", enabled: false, subject: "s", body: "b" }));
  });
});

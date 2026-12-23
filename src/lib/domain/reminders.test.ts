/**
 * Repayments due and repayment reminders: the due list, the configurable reminder schedule, automatic runs (once per
 * loan per business date, on/off rule), officer-sent reminders (permission, channels, audit) and the borrower
 * notifications they raise.
 * Run: npm test
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { fixtureDb } from "../mock/testing-fixtures";
import * as cmd from "./commands";
import { addDays, daysBetween } from "./dates";
import { deriveNotifications } from "./notifications";
import { executeCommand } from "./registry";
import { dueInstallments, dueText, reminderScheduledFor, runRepaymentReminders, sendRepaymentReminder } from "./reminders";
import type { Db, Loan } from "./types";

function as(db: Db, userId: string) {
  const actor = db.users.find((u) => u.id === userId)!;
  return { db, actor, now: `${db.config.settings.businessDate}T10:00:00.000Z`, blocked: [] } as cmd.Ctx;
}

const setRule = (db: Db, key: string, value: unknown) => {
  db.config.rules.find((r) => r.key === key)!.value = value as never;
};

/**
 * A loan in servicing whose next installment falls due at least `days` days after the business date, with the
 * business date moved to exactly `days` days before it; its borrower has an e-mail address and a phone number.
 */
function loanDueIn(days: number): { db: Db; loan: Loan } {
  const db = fixtureDb("demo-scenarios");
  for (const loan of db.loans.filter(cmd.isServicing)) {
    const next = cmd.positionOf(db, loan)?.nextDue;
    if (!next || daysBetween(cmd.today(db), next.dueDate) < days) continue;
    db.config.settings.businessDate = addDays(next.dueDate, -days);
    const b = db.borrowers.find((x) => x.id === loan.borrowerId)!;
    b.email = "borrower@example.com";
    b.phone = "+2348000000001";
    return { db, loan };
  }
  throw new Error("fixture has no loan with a future installment");
}

describe("Repayments due", () => {
  it("lists every unpaid installment of loans in servicing with the days to its due date, earliest first", () => {
    const db = fixtureDb();
    const rows = dueInstallments(db);
    assert.ok(rows.length > 0);
    for (const r of rows) {
      assert.ok(r.outstanding > 0);
      assert.equal(r.daysToDue, daysBetween(cmd.today(db), r.dueDate));
    }
    assert.deepEqual(rows.map((r) => r.dueDate), [...rows.map((r) => r.dueDate)].sort());
    const overdue = rows.filter((r) => r.daysToDue < 0);
    const loansOverdue = db.loans.filter(cmd.isServicing).filter((l) => (cmd.positionOf(db, l)?.arrearsAmount ?? 0) > 0);
    assert.equal(new Set(overdue.map((r) => r.loanId)).size, loansOverdue.length);
  });

  it("describes the days difference", () => {
    assert.equal(dueText(0), "today");
    assert.equal(dueText(1), "in 1 day");
    assert.equal(dueText(5), "in 5 days");
    assert.equal(dueText(-3), "3 days overdue");
  });
});

describe("Reminder schedule (business rules)", () => {
  it("defaults: 3 and 1 days before, on the due date, every other day while overdue for 30 days", () => {
    const db = fixtureDb();
    const on = (d: number) => reminderScheduledFor(db, d);
    assert.deepEqual([5, 3, 2, 1, 0].map(on), [false, true, false, true, true]);
    assert.deepEqual([-1, -2, -3, -4, -30, -32].map(on), [false, true, false, true, true, false]);
  });

  it("follows changed rules: daily overdue reminders, other days before, no due-date reminder, no cap", () => {
    const db = fixtureDb();
    setRule(db, "reminders.daysBefore", ["7", "2"]);
    setRule(db, "reminders.onDueDate", false);
    setRule(db, "reminders.overdue.everyDays", 1);
    setRule(db, "reminders.overdue.maxDays", 0);
    const on = (d: number) => reminderScheduledFor(db, d);
    assert.deepEqual([7, 3, 2, 0, -1, -45].map(on), [true, false, true, false, true, true]);
    setRule(db, "reminders.overdue.everyDays", 0);
    assert.equal(on(-2), false);
  });
});

describe("Automatic reminders", () => {
  it("send once per loan per business date on the configured channels, audited and notified", () => {
    const { db, loan } = loanDueIn(3);
    const before = structuredClone(db);
    const result = runRepaymentReminders(as(db, "u_sys"), { system: true });
    assert.ok(result.sent >= 1);
    const reminder = db.loans.find((l) => l.id === loan.id)!.reminders![0];
    assert.equal(reminder.trigger, "AUTOMATIC");
    assert.equal(reminder.daysToDue, 3);
    assert.deepEqual(reminder.channels, ["EMAIL", "SMS"]);
    assert.ok(db.audit.some((a) => a.action === "REPAYMENT_REMINDER_SENT" && a.entityId === loan.id));

    const msgs = deriveNotifications(before, db).filter((m) => m.event === "repayment.reminder" && m.entityId === loan.id);
    assert.deepEqual(msgs.map((m) => m.channel).sort(), ["EMAIL", "SMS"]);
    assert.ok(msgs.every((m) => m.body.includes(loan.ref) && m.body.includes("in 3 days") && !/\{\{/.test(m.body)));

    assert.equal(runRepaymentReminders(as(db, "u_sys"), { system: true }).sent, 0, "a repeat run on the same date sends nothing");
  });

  it("are skipped when the on/off rule is off, and on days the schedule does not choose", () => {
    const off = loanDueIn(3);
    setRule(off.db, "reminders.automatic.enabled", false);
    assert.equal(runRepaymentReminders(as(off.db, "u_sys"), { system: true }).sent, 0);
    const notToday = loanDueIn(2);
    runRepaymentReminders(as(notToday.db, "u_sys"), { system: true });
    assert.equal(notToday.db.loans.find((l) => l.id === notToday.loan.id)!.reminders?.length ?? 0, 0);
  });

  it("go out when the business date moves onto a reminder day", () => {
    const { db, loan } = loanDueIn(4);
    executeCommand(as(db, "u_sys"), "setBusinessDate", [addDays(cmd.today(db), 1)]);
    assert.equal(db.loans.find((l) => l.id === loan.id)!.reminders?.[0]?.daysToDue, 3);
  });

  it("a user-run needs the reminder permission", () => {
    const { db } = loanDueIn(3);
    assert.throws(() => runRepaymentReminders(as(db, "u_aud")));
    assert.ok(runRepaymentReminders(as(db, "u_col")).sent >= 1);
  });
});

describe("Manual reminders", () => {
  it("an officer sends one on the chosen channel whatever the schedule, audited and notified on that channel only", () => {
    const { db, loan } = loanDueIn(2);
    const before = structuredClone(db);
    sendRepaymentReminder(as(db, "u_lo"), loan.id, { channels: ["SMS"] });
    const reminder = db.loans.find((l) => l.id === loan.id)!.reminders![0];
    assert.equal(reminder.trigger, "MANUAL");
    assert.deepEqual(reminder.channels, ["SMS"]);
    const msgs = deriveNotifications(before, db).filter((m) => m.event === "repayment.reminder");
    assert.deepEqual(msgs.map((m) => m.channel), ["SMS"]);
  });

  it("needs the permission, a channel and a way to reach the borrower", () => {
    const { db, loan } = loanDueIn(2);
    assert.throws(() => sendRepaymentReminder(as(db, "u_aud"), loan.id, { channels: ["EMAIL"] }));
    assert.throws(() => sendRepaymentReminder(as(db, "u_lo"), loan.id, { channels: [] }), cmd.DomainError);
    db.borrowers.find((b) => b.id === loan.borrowerId)!.email = "";
    assert.throws(() => sendRepaymentReminder(as(db, "u_lo"), loan.id, { channels: ["EMAIL"] }), /no e-mail address or phone/);
  });
});

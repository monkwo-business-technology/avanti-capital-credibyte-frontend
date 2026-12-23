/**
 * Notifications (TD-005): derives the messages a committed change should send, by comparing the model before and
 * after a command, and renders them from the configured templates. Delivery (outbox, e-mail/SMS drivers) is the
 * backend's job; this module is pure so the same rules apply everywhere.
 */
import { formatMoney } from "./commands";
import type { Db, Loan, NotificationAudience, NotificationChannel, User } from "./types";
import { dueText } from "./reminders";
import { currentStep } from "./workflow";

export type OutboxMessage = {
  event: string;
  channel: NotificationChannel;
  audience: NotificationAudience;
  recipient: string;
  recipientName: string;
  subject: string;
  body: string;
  entityType: string;
  entityId: string;
};

type Person = { name: string; email?: string; phone?: string; audience: NotificationAudience };
type Values = Record<string, string | number | undefined>;

/** Replaces `{{name}}` placeholders; unknown placeholders render empty. */
export function renderTemplate(text: string, values: Values): string {
  return text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key: string) => {
    const v = values[key];
    return v === undefined || v === null ? "" : String(v);
  });
}

const staff = (db: Db) => db.users.filter((u) => u.status === "ACTIVE" && !u.borrowerId);
const userPerson = (u: User): Person => ({ name: u.name, email: u.email || undefined, phone: u.phone || undefined, audience: u.borrowerId ? "BORROWER" : "STAFF" });

function borrowerPerson(db: Db, borrowerId: string): Person[] {
  const b = db.borrowers.find((x) => x.id === borrowerId);
  return b ? [{ name: b.name, email: b.email || undefined, phone: b.phone || undefined, audience: "BORROWER" }] : [];
}

function officer(db: Db, loan: Loan): Person[] {
  const u = loan.accountOfficerId ? db.users.find((x) => x.id === loan.accountOfficerId && x.status === "ACTIVE") : undefined;
  return u ? [userPerson(u)] : [];
}

function holders(db: Db, permission: string): Person[] {
  const roles = new Set(db.roles.filter((r) => r.status === "ACTIVE" && r.permissions.includes(permission)).map((r) => r.id));
  return staff(db).filter((u) => roles.has(u.roleId)).map(userPerson);
}

/** Collections staff are those allowed to work the collections queue. */
const collectionsPermission = "collections.manage";

/** Messages a change from `before` to `after` should send, rendered from the enabled templates in `after`. */
export function deriveNotifications(before: Db, after: Db): OutboxMessage[] {
  const templates = (after.config.notificationTemplates ?? []).filter((t) => t.enabled);
  if (!templates.length) return [];
  const out: OutboxMessage[] = [];
  const seen = new Set<string>();
  const base: Values = { institution: after.config.settings.institutionName };

  /** `channels` limits the message to those channels (e.g. the channels a repayment reminder was sent on). */
  const emit = (event: string, people: Person[], values: Values, entityType: string, entityId: string, channels?: NotificationChannel[]) => {
    for (const p of people) {
      for (const t of templates.filter((x) => x.event === event && x.audience === p.audience && (!channels || channels.includes(x.channel)))) {
        const recipient = t.channel === "EMAIL" ? p.email : p.phone;
        if (!recipient) continue;
        const key = `${event}|${t.channel}|${recipient}|${entityId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const v = { ...base, ...values, recipientName: p.name };
        out.push({ event, channel: t.channel, audience: p.audience, recipient, recipientName: p.name, subject: renderTemplate(t.subject, v), body: renderTemplate(t.body, v), entityType, entityId });
      }
    }
  };

  // Approval requests that are new, or moved to another step, notify that step's approvers (never the maker).
  const prevRequests = new Map(before.requests.map((r) => [r.id, r]));
  for (const req of after.requests) {
    if (req.status !== "PENDING") continue;
    const step = currentStep(req);
    if (!step) continue;
    const prev = prevRequests.get(req.id);
    if (prev && prev.status === "PENDING" && currentStep(prev)?.id === step.id) continue;
    const approvers = staff(after).filter((u) => step.approverRoles.includes(u.roleId) && u.id !== req.makerId).map(userPerson);
    emit("approval.pending", approvers, { summary: req.summary, entityLabel: req.entityLabel, step: step.name, dueAt: step.dueAt, makerName: req.makerName }, "ApprovalRequest", req.id);
  }

  const prevLoans = new Map(before.loans.map((l) => [l.id, l]));
  for (const loan of after.loans) {
    const prev = prevLoans.get(loan.id);
    const borrower = after.borrowers.find((b) => b.id === loan.borrowerId);
    const values: Values = { loanRef: loan.ref, borrowerName: borrower?.name, amount: formatMoney(after.config, loan.approvedAmount ?? loan.requestedAmount), date: after.config.settings.businessDate };
    const customer = borrowerPerson(after, loan.borrowerId);
    const send = (event: string, people: Person[], extra: Values = {}) => emit(event, people, { ...values, ...extra }, "Loan", loan.id);

    if (prev?.status !== loan.status) {
      const reason = loan.decision?.reason;
      if (loan.status === "APPROVED") send("loan.approved", [...customer, ...officer(after, loan)]);
      if (loan.status === "REJECTED") send("loan.rejected", [...customer, ...officer(after, loan)], { reason });
      if (loan.status === "RETURNED") send("loan.returned", [...customer, ...officer(after, loan)], { reason });
      if (loan.status === "CLOSED" && prev) send("loan.closed", customer);
      if (loan.status === "IN_ARREARS" && prev) send("loan.inArrears", [...customer, ...holders(after, collectionsPermission)]);
      if (loan.status === "DELINQUENT" && prev) send("loan.delinquent", [...customer, ...holders(after, collectionsPermission)]);
    }
    if (prev && !prev.disbursement && loan.disbursement) {
      send("loan.disbursed", [...customer, ...officer(after, loan)], { amount: formatMoney(after.config, loan.disbursement.net), date: loan.disbursement.date });
    }

    const prevRepayments = new Map((prev?.repayments ?? []).map((r) => [r.id, r]));
    for (const r of loan.repayments) {
      const was = prevRepayments.get(r.id);
      const extra = { amount: formatMoney(after.config, r.amount), date: r.date, reference: r.reference };
      if (prev && !was && r.status === "POSTED") send("repayment.posted", customer, extra);
      if (was?.status === "POSTED" && r.status === "REVERSED") send("repayment.reversed", customer, { ...extra, reason: r.reversal?.reason });
    }

    const prevReminders = new Set((prev?.reminders ?? []).map((r) => r.id));
    for (const r of loan.reminders ?? []) {
      if (!prev || prevReminders.has(r.id)) continue;
      const extra = { amountDue: formatMoney(after.config, r.amountDue), dueDate: r.dueDate, dueText: dueText(r.daysToDue), installmentNo: r.installmentNo };
      emit("repayment.reminder", customer, { ...values, ...extra }, "Loan", loan.id, r.channels);
    }

    const prevInstructions = new Map((prev?.paymentInstructions ?? []).map((i) => [i.id, i]));
    for (const i of loan.paymentInstructions ?? []) {
      const was = prevInstructions.get(i.id);
      if (was?.status !== "PENDING") continue;
      const extra = { amount: formatMoney(after.config, i.amount), date: i.date, reference: i.reference };
      if (i.status === "CONFIRMED") send("payment.confirmed", customer, extra);
      if (i.status === "REJECTED") send("payment.rejected", customer, { ...extra, reason: i.rejectionReason });
    }

    const prevPromises = new Map((prev?.promises ?? []).map((p) => [p.id, p]));
    for (const p of loan.promises) {
      const was = prevPromises.get(p.id);
      if (was && was.status !== "BROKEN" && p.status === "BROKEN") send("promise.broken", [...customer, ...officer(after, loan)], { amount: formatMoney(after.config, p.amount), date: p.promiseDate });
    }
  }

  // New user accounts: a welcome message only. Credentials are never sent through the outbox.
  const prevUsers = new Set(before.users.map((u) => u.id));
  for (const u of after.users) {
    if (!prevUsers.has(u.id) && u.status === "ACTIVE") emit("user.created", [userPerson(u)], { email: u.email }, "User", u.id);
  }
  return out;
}

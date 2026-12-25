/**
 * Notifications (TD-005): derives the messages a committed change should send, by comparing the model before and
 * after a command, and renders them from the configured templates. E-mail also gets the branded HTML layout
 * (email-html.ts); IN_APP messages go to staff users' in-app inbox. Delivery (outbox, drivers, inbox storage) is the
 * backend's job; this module is pure so the same rules apply everywhere.
 */
import { formatMoney, lookupLabel } from "./commands";
import { renderEmailHtml } from "./email-html";
import type { Borrower, BorrowerDocument, Db, Loan, NotificationAudience, NotificationChannel, User } from "./types";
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
  /** EMAIL only: the message in the HTML layout. */
  html?: string;
  entityType: string;
  entityId: string;
};

/** `userId` is set for people who sign in (staff users), who can receive IN_APP messages. */
type Person = { name: string; email?: string; phone?: string; userId?: string; audience: NotificationAudience };

/** Where a template's message goes for a person: e-mail address, phone number, or (IN_APP, staff only) user id. */
function recipientFor(channel: NotificationChannel, p: Person): string | undefined {
  if (channel === "EMAIL") return p.email;
  if (channel === "SMS") return p.phone;
  return p.audience === "STAFF" ? p.userId : undefined;
}
type Values = Record<string, string | number | undefined>;

/** Replaces `{{name}}` placeholders; unknown placeholders render empty. */
export function renderTemplate(text: string, values: Values): string {
  return text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key: string) => {
    const v = values[key];
    return v === undefined || v === null ? "" : String(v);
  });
}

const staff = (db: Db) => db.users.filter((u) => u.status === "ACTIVE" && !u.borrowerId);
const userPerson = (u: User): Person => ({ name: u.name, email: u.email || undefined, phone: u.phone || undefined, userId: u.id, audience: u.borrowerId ? "BORROWER" : "STAFF" });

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

/** The active staff user with this id (e.g. a borrower's account officer, or the maker of a request). */
function activeUser(db: Db, userId: string | undefined): Person[] {
  const u = userId ? db.users.find((x) => x.id === userId && x.status === "ACTIVE") : undefined;
  return u ? [userPerson(u)] : [];
}

/**
 * Investors are external customers (not users or borrowers). The outbox only knows BORROWER and STAFF audiences, so
 * investor messages use the BORROWER (customer) audience.
 */
function investorPerson(db: Db, investorId: string): Person[] {
  const i = db.investors.find((x) => x.id === investorId);
  return i ? [{ name: i.name, email: i.email || undefined, phone: i.phone || undefined, audience: "BORROWER" }] : [];
}

/** Document type labels, listed once each ("Passport, Utility bill"). */
const documentList = (db: Db, docs: BorrowerDocument[]) => [...new Set(docs.map((d) => lookupLabel(db.config, "documentTypes", d.typeCode)))].join(", ");

/** Audit entries the change added (the backend's `before` carries no audit history, so compare by id). */
function newAudit(before: Db, after: Db) {
  const old = new Set(before.audit.map((a) => a.id));
  return after.audit.filter((a) => !old.has(a.id));
}

/** Permission to receive and read in-app notifications. */
export const inboxPermission = "notifications.inbox.view";

/** Collections staff are those allowed to work the collections queue. */
const collectionsPermission = "collections.manage";

/** Messages a change from `before` to `after` should send, rendered from the enabled templates in `after`. */
export function deriveNotifications(before: Db, after: Db): OutboxMessage[] {
  const templates = (after.config.notificationTemplates ?? []).filter((t) => t.enabled);
  if (!templates.length) return [];
  const out: OutboxMessage[] = [];
  const seen = new Set<string>();
  const base: Values = { institution: after.config.settings.institutionName };
  // In-app messages only for staff whose role may read the in-app inbox.
  const inboxRoles = new Set(after.roles.filter((r) => r.status === "ACTIVE" && r.permissions.includes(inboxPermission)).map((r) => r.id));
  const inboxUsers = new Set(after.users.filter((u) => u.status === "ACTIVE" && inboxRoles.has(u.roleId)).map((u) => u.id));

  /** `channels` limits the message to those channels (e.g. the channels a repayment reminder was sent on). */
  const emit = (event: string, people: Person[], values: Values, entityType: string, entityId: string, channels?: NotificationChannel[]) => {
    for (const p of people) {
      for (const t of templates.filter((x) => x.event === event && x.audience === p.audience && (!channels || channels.includes(x.channel)))) {
        const recipient = recipientFor(t.channel, p);
        if (!recipient || (t.channel === "IN_APP" && !inboxUsers.has(recipient))) continue;
        const key = `${event}|${t.channel}|${recipient}|${entityId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const v = { ...base, ...values, recipientName: p.name };
        const subject = renderTemplate(t.subject, v);
        const body = renderTemplate(t.body, v);
        const html = t.channel === "EMAIL" ? renderEmailHtml(after.config, { subject, body }) : undefined;
        out.push({ event, channel: t.channel, audience: p.audience, recipient, recipientName: p.name, subject, body, ...(html ? { html } : {}), entityType, entityId });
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

  // A request that reached its final decision tells the maker the outcome.
  for (const req of after.requests) {
    if (prevRequests.get(req.id)?.status !== "PENDING" || req.status === "PENDING") continue;
    const values = { summary: req.summary, entityLabel: req.entityLabel, outcome: req.status.toLowerCase(), decidedBy: req.checkerName, note: req.decisionNote?.trim() || "No note was added." };
    emit("approval.decided", activeUser(after, req.makerId), values, "ApprovalRequest", req.id);
  }
  const added = newAudit(before, after);
  const today = after.config.settings.businessDate;
  const money = (minor: number) => formatMoney(after.config, minor);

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
    // Submission (staff or portal, first time or after a return) stamps submittedAt; nothing else sets it.
    if (loan.submittedAt && loan.submittedAt !== prev?.submittedAt) {
      send("application.submitted", [...customer, ...officer(after, loan), ...holders(after, "applications.review")], { amount: money(loan.requestedAmount) });
    }
    if (prev && !prev.writeOff && loan.writeOff) {
      send("loan.writtenOff", [...officer(after, loan), ...holders(after, collectionsPermission)], { amount: money(loan.writeOff.principal), reason: loan.writeOff.reason });
    }
    if (prev) {
      // Restructuring adds schedule v2+ (disbursement creates v1; the application preview is v0).
      const prevVersions = new Set(prev.schedules.map((s) => s.version));
      const restructured = loan.schedules.find((s) => s.version >= 2 && !prevVersions.has(s.version));
      if (restructured) {
        send("loan.restructured", [...customer, ...officer(after, loan)], { amount: money(restructured.principal), date: restructured.startDate, tenure: restructured.tenure, annualRate: `${restructured.annualRate}%`, reason: restructured.reason.replace(/^Restructure:\s*/, "") });
      }
      // Late penalties newly assessed on installments that already existed.
      const prevPlans = new Map(prev.schedules.flatMap((s) => s.installments.map((i) => [`${s.version}:${i.no}`, i] as const)));
      const assessed = loan.schedules.flatMap((s) => s.installments.filter((i) => i.penaltyAssessedOn && i.penalty > 0 && prevPlans.has(`${s.version}:${i.no}`) && !prevPlans.get(`${s.version}:${i.no}`)!.penaltyAssessedOn));
      if (assessed.length) {
        send("penalty.assessed", customer, { amount: money(assessed.reduce((a, i) => a + i.penalty, 0)), date: assessed[0].penaltyAssessedOn, installmentNo: assessed.map((i) => i.no).join(", ") });
      }
      const prevEscalations = new Set((prev.escalations ?? []).map((e) => e.id));
      const escalation = (loan.escalations ?? []).find((e) => !prevEscalations.has(e.id));
      if (escalation) {
        send("loan.escalated", [...holders(after, collectionsPermission), ...officer(after, loan)], { level: lookupLabel(after.config, "escalationLevels", escalation.level), reason: escalation.reason, escalatedBy: escalation.by });
      }
      const deposit = loan.securityDeposit;
      if (prev.securityDeposit?.status === "HELD" && deposit && deposit.status !== "HELD") {
        send(deposit.status === "REFUNDED" ? "securityDeposit.refunded" : "securityDeposit.applied", customer, { amount: money(deposit.amount), date: deposit.settledAt?.slice(0, 10) ?? today });
      }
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
      if (prev && !was && i.status === "PENDING") send("payment.reported", holders(after, "repayments.post"), { amount: money(i.amount), date: i.date, reference: i.reference });
      if (was?.status !== "PENDING") continue;
      const extra = { amount: formatMoney(after.config, i.amount), date: i.date, reference: i.reference };
      if (i.status === "CONFIRMED") send("payment.confirmed", customer, extra);
      if (i.status === "REJECTED") send("payment.rejected", customer, { ...extra, reason: i.rejectionReason });
    }

    const prevPromises = new Map((prev?.promises ?? []).map((p) => [p.id, p]));
    for (const p of loan.promises) {
      const was = prevPromises.get(p.id);
      if (was && was.status !== "BROKEN" && p.status === "BROKEN") send("promise.broken", [...customer, ...officer(after, loan)], { amount: formatMoney(after.config, p.amount), date: p.promiseDate });
      if (prev && !was && p.status === "OPEN") send("promise.recorded", customer, { amount: money(p.amount), date: p.promiseDate });
      if (was && was.status !== "KEPT" && p.status === "KEPT") send("promise.kept", officer(after, loan), { amount: money(p.amount), date: p.promiseDate });
    }
  }

  // KYC: documents uploaded, rejected or expired, and the borrower's KYC becoming verified (one message per borrower).
  const kycNotices = (prev: Borrower, b: Borrower) => {
    const prevDocs = new Map(prev.documents.map((d) => [d.id, d]));
    const customer = borrowerPerson(after, b.id);
    const officers = activeUser(after, b.accountOfficerId);
    const send = (event: string, people: Person[], extra: Values = {}) => emit(event, people, { borrowerName: b.name, borrowerRef: b.ref, ...extra }, "Borrower", b.id);
    const movedTo = (status: BorrowerDocument["status"]) =>
      b.documents.filter((d) => {
        const was = prevDocs.get(d.id);
        return was && was.status !== status && d.status === status;
      });
    const uploaded = b.documents.filter((d) => !prevDocs.has(d.id) && d.status === "PENDING");
    if (uploaded.length) {
      // The uploader is never asked to verify their own upload.
      const uploaders = new Set(uploaded.map((d) => d.uploadedById).filter(Boolean));
      send("kyc.documentUploaded", holders(after, "borrowers.kyc.verify").filter((p) => !p.userId || !uploaders.has(p.userId)), { documents: documentList(after, uploaded), uploadedBy: uploaded[0].uploadedBy });
    }
    const rejected = movedTo("REJECTED");
    if (rejected.length) send("kyc.documentRejected", [...customer, ...officers], { documents: documentList(after, rejected), reason: rejected.map((d) => d.note?.trim()).filter(Boolean).join("; ") || "Not stated" });
    const expired = movedTo("EXPIRED");
    if (expired.length) send("kyc.documentExpired", [...customer, ...officers], { documents: documentList(after, expired) });
    if (prev.kycStatus !== "VERIFIED" && b.kycStatus === "VERIFIED") send("kyc.verified", [...customer, ...officers]);
  };
  const prevBorrowers = new Map(before.borrowers.map((b) => [b.id, b]));
  for (const b of after.borrowers) {
    const prev = prevBorrowers.get(b.id);
    if (prev) kycNotices(prev, b);
  }

  // Investments (to the investor). Records imported from a legacy register are not announced.
  const prevInvestments = new Map(before.investments.map((i) => [i.id, i]));
  for (const inv of after.investments) {
    const prev = prevInvestments.get(inv.id);
    if (!prev && inv.migration) continue;
    const investor = investorPerson(after, inv.investorId);
    const send = (event: string, extra: Values) => emit(event, investor, { investmentRef: inv.ref, investorName: investor[0]?.name, amount: money(inv.amount), date: today, ...extra }, "Investment", inv.id);
    // A rollover books the new investment in the same change: the old one's rollover notice covers it.
    if (inv.status === "ACTIVE" && prev?.status !== "ACTIVE" && !(inv.rolledFromId && !prev)) {
      send("investment.booked", { date: inv.effectiveDate, annualRate: `${inv.annualRate}%`, maturityDate: inv.maturityDate });
    }
    if (!prev) continue;
    const migratedPayouts = added.some((a) => a.action === "INVESTMENT_MIGRATED_PAYOUTS" && a.entityId === inv.id);
    const paid = migratedPayouts ? [] : inv.payouts.filter((p) => p.paidAt && !prev.payouts.find((x) => x.no === p.no)?.paidAt);
    if (paid.length) {
      const net = paid.reduce((a, p) => a + p.interest + p.principal - (p.withholdingTax ?? 0), 0);
      send("investment.payout", { amount: money(net), date: paid[0].paidAt, reference: paid.map((p) => p.reference).filter(Boolean).join(", ") });
    }
    if (prev.status !== "LIQUIDATED" && inv.status === "LIQUIDATED" && inv.liquidation) {
      send("investment.liquidated", { amount: money(inv.liquidation.payout), date: inv.liquidation.date, reason: inv.liquidation.reason });
    }
    const successor = after.investments.find((x) => x.rolledFromId === inv.id);
    if (prev.status !== "ROLLED_OVER" && inv.status === "ROLLED_OVER" && successor) {
      send("investment.rolledOver", { amount: money(successor.amount), date: successor.effectiveDate, newRef: successor.ref, annualRate: `${successor.annualRate}%`, maturityDate: successor.maturityDate });
    }
  }

  // Credit bureau inquiries that came back unavailable or in error: the requester and the account officer.
  const prevReports = new Set(before.bureauReports.map((r) => r.id));
  for (const r of after.bureauReports) {
    if (prevReports.has(r.id) || r.status === "SUCCESS") continue;
    const borrower = after.borrowers.find((b) => b.id === r.borrowerId);
    const loan = r.loanId ? after.loans.find((l) => l.id === r.loanId) : undefined;
    const requester = added.find((a) => a.action === "BUREAU_INQUIRY_UNAVAILABLE" && a.entityId === r.borrowerId)?.actorId;
    const people = [...activeUser(after, requester), ...(loan ? officer(after, loan) : []), ...activeUser(after, borrower?.accountOfficerId)];
    const reason = r.summary?.reason !== undefined ? String(r.summary.reason) : r.status === "ERROR" ? "Error" : "Unavailable";
    emit("bureau.unavailable", people, { borrowerName: borrower?.name, borrowerRef: borrower?.ref, bureauName: r.bureauName, reason }, "Borrower", r.borrowerId);
  }

  // Account changes: deactivation and a new role.
  const prevUserById = new Map(before.users.map((u) => [u.id, u]));
  for (const u of after.users) {
    const prev = prevUserById.get(u.id);
    if (!prev) continue;
    if (prev.status !== "INACTIVE" && u.status === "INACTIVE") emit("user.deactivated", [userPerson(u)], { email: u.email }, "User", u.id);
    if (prev.roleId !== u.roleId && u.status === "ACTIVE") emit("user.roleChanged", [userPerson(u)], { email: u.email, roleName: after.roles.find((r) => r.id === u.roleId)?.name ?? u.roleId }, "User", u.id);
  }

  // New user accounts: a welcome message only. Credentials are never sent through the outbox.
  const prevUsers = new Set(before.users.map((u) => u.id));
  for (const u of after.users) {
    if (!prevUsers.has(u.id) && u.status === "ACTIVE") emit("user.created", [userPerson(u)], { email: u.email }, "User", u.id);
  }
  return out;
}

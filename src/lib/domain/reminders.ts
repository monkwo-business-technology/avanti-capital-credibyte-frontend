/**
 * Repayments due and repayment reminders. The due list shows every unpaid installment of loans in servicing with the
 * days between the business date and its due date (negative when overdue). Reminders go to the borrower by e-mail
 * and/or SMS through the notification outbox (event "repayment.reminder"): officers send them by hand, and the
 * automatic run sends them on the days the "Repayment reminders" business rules choose (days before the due date, on
 * the due date, every N days while overdue). An automatic reminder is sent at most once per loan per business date.
 */
import { audit, DomainError, formatMoney, getLoan, guard, isServicing, newId, positionOf, today, type CommandResult, type Ctx } from "./commands";
import { daysBetween } from "./dates";
import { ruleBool, ruleList, ruleNumber } from "./rules";
import type { Borrower, Db, IsoDate, Loan, Minor, NotificationChannel, RepaymentReminder } from "./types";

export const reminderChannels: NotificationChannel[] = ["EMAIL", "SMS"];

export type DueInstallment = {
  id: string;
  loanId: string;
  loanRef: string;
  loanStatus: Loan["status"];
  borrowerId: string;
  borrowerName: string;
  phone: string;
  whatsappNumber?: string;
  email: string;
  installmentNo: number;
  dueDate: IsoDate;
  /** Unpaid amount of the installment. */
  outstanding: Minor;
  /** Days from the business date to the due date: 0 = due today, negative = days overdue. */
  daysToDue: number;
  lastReminder?: RepaymentReminder;
};

/** Every unpaid installment of loans in servicing, earliest due first. */
export function dueInstallments(db: Db, asOf: IsoDate = today(db)): DueInstallment[] {
  const rows: DueInstallment[] = [];
  for (const loan of db.loans.filter(isServicing)) {
    const pos = positionOf(db, loan, asOf);
    if (!pos) continue;
    const b = db.borrowers.find((x) => x.id === loan.borrowerId);
    for (const st of pos.installments.filter((i) => i.outstanding > 0)) {
      rows.push({
        id: `${loan.id}:${st.no}`,
        loanId: loan.id,
        loanRef: loan.ref,
        loanStatus: loan.status,
        borrowerId: loan.borrowerId,
        borrowerName: b?.name ?? "",
        phone: b?.phone ?? "",
        whatsappNumber: b?.whatsappNumber || undefined,
        email: b?.email ?? "",
        installmentNo: st.no,
        dueDate: st.dueDate,
        outstanding: st.outstanding,
        daysToDue: daysBetween(asOf, st.dueDate),
        lastReminder: loan.reminders?.find((r) => r.installmentNo === st.no),
      });
    }
  }
  return rows.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.loanRef.localeCompare(b.loanRef));
}

/** "in 3 days", "today" or "3 days overdue". */
export function dueText(daysToDue: number): string {
  if (daysToDue === 0) return "today";
  const n = Math.abs(daysToDue);
  const days = `${n} day${n === 1 ? "" : "s"}`;
  return daysToDue > 0 ? `in ${days}` : `${days} overdue`;
}

/** Whether the reminder rules send an automatic reminder for an installment `daysToDue` days from its due date. */
export function reminderScheduledFor(db: Db, daysToDue: number): boolean {
  const c = db.config;
  if (daysToDue > 0) return ruleList(c, "reminders.daysBefore").map(Number).includes(daysToDue);
  if (daysToDue === 0) return ruleBool(c, "reminders.onDueDate");
  const every = ruleNumber(c, "reminders.overdue.everyDays");
  const maxDays = ruleNumber(c, "reminders.overdue.maxDays");
  const late = -daysToDue;
  if (every <= 0 || (maxDays > 0 && late > maxDays)) return false;
  return late % every === 0;
}

/** The installment a reminder is about (the earliest unpaid one) and the amount to pay (everything already due, else that installment). */
function reminderFocus(db: Db, loan: Loan) {
  const pos = positionOf(db, loan);
  const next = pos?.nextDue;
  if (!pos || !next) return undefined;
  const asOf = today(db);
  const daysToDue = daysBetween(asOf, next.dueDate);
  const dueNow = pos.installments.filter((i) => i.outstanding > 0 && i.dueDate <= asOf).reduce((a, i) => a + i.outstanding, 0);
  return { installment: next, daysToDue, amountDue: daysToDue <= 0 ? dueNow : next.outstanding };
}

/** Channels the borrower can be reached on (an e-mail address for EMAIL, a phone number for SMS). */
function reachable(b: Borrower | undefined, channels: NotificationChannel[]): NotificationChannel[] {
  return channels.filter((ch) => (ch === "EMAIL" ? !!b?.email : !!b?.phone));
}

function record(ctx: Ctx, loan: Loan, channels: NotificationChannel[], trigger: RepaymentReminder["trigger"]): RepaymentReminder | undefined {
  const focus = reminderFocus(ctx.db, loan);
  if (!focus) return undefined;
  const reminder: RepaymentReminder = {
    id: newId(ctx.db, "rem"),
    installmentNo: focus.installment.no,
    dueDate: focus.installment.dueDate,
    date: today(ctx.db),
    daysToDue: focus.daysToDue,
    amountDue: focus.amountDue,
    channels,
    trigger,
    at: ctx.now,
    by: ctx.actor.name,
  };
  loan.reminders = [reminder, ...(loan.reminders ?? [])];
  audit(ctx, {
    action: "REPAYMENT_REMINDER_SENT",
    entityType: "Loan",
    entityId: loan.id,
    entityLabel: loan.ref,
    summary: `${trigger === "AUTOMATIC" ? "Automatic" : "Manual"} repayment reminder (${channels.join(", ")}): ${formatMoney(ctx.db.config, reminder.amountDue)} for installment #${reminder.installmentNo}, due ${reminder.dueDate} (${dueText(reminder.daysToDue)})`,
  });
  return reminder;
}

/** Officer-sent reminder for one loan, on the chosen channels, whatever the reminder schedule says. */
export function sendRepaymentReminder(ctx: Ctx, loanId: string, input: { channels: NotificationChannel[] }): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "repayments.reminders.send", "REPAYMENT_REMINDER", "Loan", loan.id, loan.ref);
  if (!isServicing(loan)) throw new DomainError("Reminders can only be sent for loans in servicing.");
  const chosen = [...new Set(input.channels)].filter((c) => reminderChannels.includes(c));
  if (!chosen.length) throw new DomainError("Choose at least one channel.");
  const channels = reachable(ctx.db.borrowers.find((b) => b.id === loan.borrowerId), chosen);
  if (!channels.length) throw new DomainError("The borrower has no e-mail address or phone number for the chosen channels.");
  const reminder = record(ctx, loan, channels, "MANUAL");
  if (!reminder) throw new DomainError("The loan has nothing left to pay.");
  return { message: `Reminder sent by ${channels.join(" and ")}.` };
}

/**
 * Automatic reminders for every loan in servicing whose earliest unpaid installment is on a reminder day. Runs when
 * the business date moves, on the API's reminder timer, or on demand ("Run reminders now"); repeat runs on the same
 * business date send nothing new. With `system` the permission check and the on/off rule are the caller's.
 */
export function runRepaymentReminders(ctx: Ctx, opts: { system?: boolean } = {}): CommandResult & { sent: number } {
  if (!opts.system) guard(ctx, "repayments.reminders.send", "REPAYMENT_REMINDERS_RUN");
  else if (!ruleBool(ctx.db.config, "reminders.automatic.enabled")) return { message: "Automatic reminders are off.", sent: 0 };
  const date = today(ctx.db);
  const configured = ruleList(ctx.db.config, "reminders.channels").filter((c): c is NotificationChannel => reminderChannels.includes(c as NotificationChannel));
  let sent = 0;
  for (const loan of ctx.db.loans.filter(isServicing)) {
    if (loan.reminders?.some((r) => r.trigger === "AUTOMATIC" && r.date === date)) continue;
    const focus = reminderFocus(ctx.db, loan);
    if (!focus || !reminderScheduledFor(ctx.db, focus.daysToDue)) continue;
    const channels = reachable(ctx.db.borrowers.find((b) => b.id === loan.borrowerId), configured);
    if (!channels.length) continue;
    if (record(ctx, loan, channels, "AUTOMATIC")) sent += 1;
  }
  if (sent || !opts.system) {
    audit(ctx, { action: "REPAYMENT_REMINDERS_RUN", entityType: "Portfolio", entityId: "-", summary: `Repayment reminders run for ${date}: ${sent} reminder(s) sent` });
  }
  return { message: `${sent} reminder(s) sent for ${date}.`, sent };
}

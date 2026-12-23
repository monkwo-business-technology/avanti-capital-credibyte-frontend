/**
 * Notification events the system raises (TD-005). Message text lives in configurable templates
 * (Config.notificationTemplates); this catalogue only names the events and the placeholders each one fills in.
 */
import type { NotificationAudience } from "./types";

export type NotificationEventDef = { event: string; label: string; audiences: NotificationAudience[]; placeholders: string[] };

const common = ["recipientName", "institution"];
const loan = [...common, "loanRef", "borrowerName", "amount", "date"];

export const notificationEvents: NotificationEventDef[] = [
  { event: "approval.pending", label: "Approval waiting for a decision", audiences: ["STAFF"], placeholders: [...common, "summary", "entityLabel", "step", "dueAt", "makerName"] },
  { event: "loan.approved", label: "Loan approved", audiences: ["BORROWER", "STAFF"], placeholders: loan },
  { event: "loan.rejected", label: "Loan rejected", audiences: ["BORROWER", "STAFF"], placeholders: [...loan, "reason"] },
  { event: "loan.returned", label: "Loan returned for modification", audiences: ["BORROWER", "STAFF"], placeholders: [...loan, "reason"] },
  { event: "loan.disbursed", label: "Loan disbursed", audiences: ["BORROWER", "STAFF"], placeholders: loan },
  { event: "loan.closed", label: "Loan paid off", audiences: ["BORROWER"], placeholders: loan },
  { event: "loan.inArrears", label: "Loan in arrears", audiences: ["BORROWER", "STAFF"], placeholders: loan },
  { event: "loan.delinquent", label: "Loan delinquent", audiences: ["BORROWER", "STAFF"], placeholders: loan },
  { event: "repayment.posted", label: "Repayment posted", audiences: ["BORROWER"], placeholders: [...loan, "reference"] },
  { event: "repayment.reminder", label: "Repayment reminder", audiences: ["BORROWER"], placeholders: [...loan, "amountDue", "dueDate", "dueText", "installmentNo"] },
  { event: "repayment.reversed", label: "Repayment reversed", audiences: ["BORROWER"], placeholders: [...loan, "reference", "reason"] },
  { event: "payment.confirmed", label: "Reported payment confirmed", audiences: ["BORROWER"], placeholders: [...loan, "reference"] },
  { event: "payment.rejected", label: "Reported payment rejected", audiences: ["BORROWER"], placeholders: [...loan, "reference", "reason"] },
  { event: "promise.broken", label: "Promise to pay broken", audiences: ["BORROWER", "STAFF"], placeholders: [...loan] },
  { event: "PASSWORD_RESET_REQUESTED", label: "Password reset requested", audiences: ["BORROWER", "STAFF"], placeholders: [...common, "email", "resetUrl", "expiresMinutes"] },
  { event: "user.created", label: "User account created", audiences: ["BORROWER", "STAFF"], placeholders: [...common, "email"] },
];

export function notificationEvent(event: string): NotificationEventDef | undefined {
  return notificationEvents.find((e) => e.event === event);
}

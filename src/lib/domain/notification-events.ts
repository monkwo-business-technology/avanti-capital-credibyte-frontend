/**
 * Notification events the system raises (TD-005). Message text lives in configurable templates
 * (Config.notificationTemplates); this catalogue only names the events and the placeholders each one fills in.
 */
import type { NotificationAudience } from "./types";

export type NotificationEventDef = { event: string; label: string; audiences: NotificationAudience[]; placeholders: string[] };

const common = ["recipientName", "institution"];
const loan = [...common, "loanRef", "borrowerName", "amount", "date"];
const kyc = [...common, "borrowerName", "borrowerRef"];
/**
 * Investors are external customers, not borrowers or users; their messages use the BORROWER audience (the customer
 * audience — the only external one the outbox knows) so that administrators edit them with the other customer texts.
 */
const investment = [...common, "investmentRef", "investorName", "amount", "date"];
/** Security notices (sent by the backend auth service). Never carry secrets or links. */
const security = [...common, "email", "date"];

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
  { event: "application.submitted", label: "Loan application submitted", audiences: ["BORROWER", "STAFF"], placeholders: loan },
  { event: "kyc.documentUploaded", label: "KYC document awaiting verification", audiences: ["STAFF"], placeholders: [...kyc, "documents", "uploadedBy"] },
  { event: "kyc.documentRejected", label: "KYC document rejected", audiences: ["BORROWER", "STAFF"], placeholders: [...kyc, "documents", "reason"] },
  { event: "kyc.documentExpired", label: "KYC document expired", audiences: ["BORROWER", "STAFF"], placeholders: [...kyc, "documents"] },
  { event: "kyc.verified", label: "KYC verified", audiences: ["BORROWER", "STAFF"], placeholders: kyc },
  { event: "approval.decided", label: "Approval request decided (to the initiator)", audiences: ["STAFF"], placeholders: [...common, "summary", "entityLabel", "outcome", "decidedBy", "note"] },
  { event: "penalty.assessed", label: "Late penalty assessed", audiences: ["BORROWER"], placeholders: [...loan, "installmentNo"] },
  { event: "promise.recorded", label: "Promise to pay recorded", audiences: ["BORROWER"], placeholders: loan },
  { event: "promise.kept", label: "Promise to pay kept", audiences: ["STAFF"], placeholders: loan },
  { event: "loan.restructured", label: "Loan restructured", audiences: ["BORROWER", "STAFF"], placeholders: [...loan, "tenure", "annualRate", "reason"] },
  { event: "loan.writtenOff", label: "Loan written off", audiences: ["STAFF"], placeholders: [...loan, "reason"] },
  { event: "loan.escalated", label: "Loan escalated (collections)", audiences: ["STAFF"], placeholders: [...loan, "level", "reason", "escalatedBy"] },
  { event: "payment.reported", label: "Borrower reported a payment", audiences: ["STAFF"], placeholders: [...loan, "reference"] },
  { event: "securityDeposit.refunded", label: "Security deposit refunded", audiences: ["BORROWER"], placeholders: loan },
  { event: "securityDeposit.applied", label: "Security deposit applied to the loan", audiences: ["BORROWER"], placeholders: loan },
  { event: "investment.booked", label: "Investment confirmed (to the investor)", audiences: ["BORROWER"], placeholders: [...investment, "annualRate", "maturityDate"] },
  { event: "investment.payout", label: "Investment payout made (to the investor)", audiences: ["BORROWER"], placeholders: [...investment, "reference"] },
  { event: "investment.liquidated", label: "Investment liquidated (to the investor)", audiences: ["BORROWER"], placeholders: [...investment, "reason"] },
  { event: "investment.rolledOver", label: "Investment rolled over (to the investor)", audiences: ["BORROWER"], placeholders: [...investment, "newRef", "annualRate", "maturityDate"] },
  { event: "user.deactivated", label: "User account deactivated", audiences: ["BORROWER", "STAFF"], placeholders: [...common, "email"] },
  { event: "user.roleChanged", label: "User role changed", audiences: ["STAFF"], placeholders: [...common, "email", "roleName"] },
  { event: "bureau.unavailable", label: "Credit bureau check failed", audiences: ["STAFF"], placeholders: [...kyc, "bureauName", "reason"] },
  { event: "password.changed", label: "Password changed (security notice)", audiences: ["BORROWER", "STAFF"], placeholders: [...security, "method"] },
  { event: "mfa.enabled", label: "Two-factor authentication turned on (security notice)", audiences: ["BORROWER", "STAFF"], placeholders: security },
  { event: "mfa.disabled", label: "Two-factor authentication turned off (security notice)", audiences: ["BORROWER", "STAFF"], placeholders: security },
  { event: "mfa.reset", label: "Two-factor authentication reset by an administrator (security notice)", audiences: ["BORROWER", "STAFF"], placeholders: security },
];

/** Events the backend auth service queues itself (not derived from a model change). */
export const securityNoticeEvents = ["password.changed", "mfa.enabled", "mfa.disabled", "mfa.reset"] as const;

export function notificationEvent(event: string): NotificationEventDef | undefined {
  return notificationEvents.find((e) => e.event === event);
}

/** WhatsApp outreach contexts (see whatsapp.ts): the situations an officer opens a pre-filled WhatsApp chat in. */
export type WhatsAppContextDef = { context: string; label: string; placeholders: string[] };

const waCommon = ["borrowerName", "officerName", "institution"];
const waLoan = [...waCommon, "loanRef", "amount"];

/** Situations an officer opens a WhatsApp chat in, and the values each message can use. */
export const whatsappContexts: WhatsAppContextDef[] = [
  { context: "borrower.general", label: "General contact (borrower page)", placeholders: waCommon },
  { context: "kyc.documentsMissing", label: "KYC documents outstanding", placeholders: [...waCommon, "documents"] },
  { context: "application.returned", label: "Application returned for changes", placeholders: [...waLoan, "reason"] },
  { context: "loan.approved", label: "Loan approved", placeholders: waLoan },
  { context: "loan.active", label: "Loan in good standing", placeholders: [...waLoan, "dueDate"] },
  { context: "repayment.upcoming", label: "Repayment coming up", placeholders: [...waLoan, "amountDue", "dueDate", "dueText"] },
  { context: "repayment.dueToday", label: "Repayment due today", placeholders: [...waLoan, "amountDue", "dueDate"] },
  { context: "repayment.overdue", label: "Repayment overdue", placeholders: [...waLoan, "amountDue", "dueDate", "dueText"] },
];

export function whatsappContext(context: string): WhatsAppContextDef | undefined {
  return whatsappContexts.find((c) => c.context === context);
}

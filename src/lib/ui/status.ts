import type { Tone } from "@credigit/web-ui";

/** Display mapping for workflow states (presentation only — the states themselves are defined by the PRD lifecycle). */
export const loanStatusTones: Record<string, Tone> = {
  DRAFT: "neutral",
  SUBMITTED: "info",
  UNDER_REVIEW: "info",
  RETURNED: "warning",
  APPROVED: "success",
  REJECTED: "danger",
  CANCELLED: "neutral",
  ACTIVE: "brand",
  IN_ARREARS: "warning",
  DELINQUENT: "danger",
  RESTRUCTURED: "warning",
  CLOSED: "success",
  WRITTEN_OFF: "neutral",
};

export const loanStatusLabels: Record<string, string> = {
  DRAFT: "Draft",
  SUBMITTED: "Submitted",
  UNDER_REVIEW: "Under Review",
  RETURNED: "Returned for Modification",
  APPROVED: "Approved",
  REJECTED: "Rejected",
  CANCELLED: "Cancelled",
  ACTIVE: "Active",
  IN_ARREARS: "In Arrears",
  DELINQUENT: "Delinquent",
  RESTRUCTURED: "Restructured",
  CLOSED: "Closed - Paid Off",
  WRITTEN_OFF: "Written Off",
};

export const kycTones: Record<string, Tone> = { PENDING: "warning", VERIFIED: "success", REJECTED: "danger", EXPIRED: "neutral" };
export const outcomeTones: Record<string, Tone> = { PASSED: "success", FLAGGED: "warning", FAILED: "danger" };
export const installmentTones: Record<string, Tone> = { PENDING: "neutral", PARTIALLY_PAID: "info", PAID: "success", OVERDUE: "danger" };
export const productStatusTones: Record<string, Tone> = { DRAFT: "neutral", PENDING_ACTIVATION: "info", ACTIVE: "success", INACTIVE: "neutral" };
export const requestStatusTones: Record<string, Tone> = { PENDING: "info", APPROVED: "success", REJECTED: "danger" };
export const ptpTones: Record<string, Tone> = { OPEN: "info", KEPT: "success", BROKEN: "danger" };
export const repaymentTones: Record<string, Tone> = { POSTED: "success", REVERSED: "danger" };
export const bureauTones: Record<string, Tone> = { SUCCESS: "success", UNAVAILABLE: "warning", ERROR: "danger" };

export const preDisbursementStatuses = ["DRAFT", "SUBMITTED", "UNDER_REVIEW", "RETURNED", "APPROVED", "REJECTED", "CANCELLED"];

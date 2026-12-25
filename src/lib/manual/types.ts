/**
 * User manual content model. Tutorials are tagged with the permissions that unlock them, never with role names: which
 * roles a tutorial is shown under follows the live role configuration (Roles & limits), so the manual stays right
 * when an administrator changes what a role may do.
 */

/** Manual chapters, in reading order. */
export const manualChapters = [
  { id: "getting-started", label: "Getting started" },
  { id: "dashboard", label: "Dashboard" },
  { id: "borrowers", label: "Borrowers & KYC" },
  { id: "origination", label: "Applications & underwriting" },
  { id: "disbursement", label: "Disbursement" },
  { id: "repayments", label: "Repayments, due dates & reminders" },
  { id: "collections", label: "Collections & restructuring" },
  { id: "governance", label: "Approvals & audit" },
  { id: "reports", label: "Reports" },
  { id: "investments", label: "Investments" },
  { id: "finance", label: "Finance & statements" },
  { id: "admin", label: "Administration" },
  { id: "portal", label: "Borrower self-service portal" },
] as const;

export type ManualChapterId = (typeof manualChapters)[number]["id"];

/** One how-to tutorial. */
export type ManualTopic = {
  /** Stable kebab-case id, unique across the manual (used in links: /help#id). */
  id: string;
  chapter: ManualChapterId;
  /** Task-style title, e.g. "Register a new borrower". */
  title: string;
  /** One or two sentences: what the task is for and when to do it. */
  summary: string;
  /**
   * Permission keys that unlock the task (any of them is enough), from the permission catalogue
   * (src/lib/domain/permissions.ts). Empty = every signed-in user of the audience.
   */
  permissions: string[];
  /** Who signs in to do it: staff workspace, borrower self-service portal, or both. */
  audience: "staff" | "borrower" | "all";
  /** Where to find it, as the menu path, e.g. "Lending → Borrowers → New borrower". */
  where: string;
  /** Numbered steps; each is one action in the screen's own words (button and field labels in quotes). */
  steps: string[];
  /** Optional good-to-know notes: rules that apply, approvals that follow, common mistakes. */
  tips?: string[];
  /** Ids of related topics. */
  related?: string[];
};

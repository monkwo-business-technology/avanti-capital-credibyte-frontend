/**
 * Permission catalogue: every guarded action in the application. Which roles hold which permission
 * (and their approval limits) is configuration (see Roles & Permissions), never code.
 */
import { ruleText } from "./rules";
import type { Config } from "./types";

export const permissionModules = [
  { id: "dashboard", label: "Dashboard" },
  { id: "borrowers", label: "Borrowers & KYC" },
  { id: "origination", label: "Origination & Underwriting" },
  { id: "disbursement", label: "Disbursement" },
  { id: "repayments", label: "Repayments" },
  { id: "collections", label: "Collections & Restructuring" },
  { id: "governance", label: "Approvals & Audit" },
  { id: "reports", label: "Reports" },
  { id: "investments", label: "Investments" },
  { id: "finance", label: "Finance & statements" },
  { id: "admin", label: "Administration" },
  { id: "portal", label: "Borrower self-service" },
  { id: "help", label: "Help, manual & notifications" },
] as const;

export const permissions = [
  { key: "dashboard.view", label: "View dashboard", module: "dashboard", level: "view" },
  // Drill-down into the records behind each dashboard figure, one permission per widget (see drilldown.ts).
  { key: "dashboard.drilldown.kpis", label: "Drill into dashboard KPI tiles", module: "dashboard", level: "view" },
  { key: "dashboard.drilldown.monthly", label: "Drill into monthly disbursements and collections", module: "dashboard", level: "view" },
  { key: "dashboard.drilldown.status", label: "Drill into loans by status", module: "dashboard", level: "view" },
  { key: "dashboard.drilldown.aging", label: "Drill into aging buckets", module: "dashboard", level: "view" },
  { key: "dashboard.drilldown.queues", label: "Drill into work queues", module: "dashboard", level: "view" },
  { key: "borrowers.view", label: "View borrowers", module: "borrowers", level: "view" },
  { key: "borrowers.create", label: "Register borrowers", module: "borrowers", level: "edit" },
  { key: "borrowers.edit", label: "Edit borrower profiles", module: "borrowers", level: "edit" },
  { key: "borrowers.riskTier.override", label: "Override borrower risk tier", module: "borrowers", level: "edit", sensitive: true },
  { key: "borrowers.documents.upload", label: "Upload KYC documents", module: "borrowers", level: "edit" },
  { key: "borrowers.kyc.verify", label: "Verify KYC documents", module: "borrowers", level: "edit", sensitive: true },
  { key: "applications.view", label: "View applications and loans", module: "origination", level: "view" },
  { key: "applications.create", label: "Create and submit applications", module: "origination", level: "edit" },
  { key: "applications.review", label: "Start review / return applications", module: "origination", level: "edit" },
  { key: "applications.approve", label: "Approve or reject applications", module: "origination", level: "edit", sensitive: true },
  { key: "applications.eligibility.override", label: "Sign off manual eligibility", module: "origination", level: "edit", sensitive: true },
  { key: "applications.collateral.manage", label: "Record collateral", module: "origination", level: "edit" },
  { key: "bureau.check", label: "Run credit bureau check", module: "origination", level: "edit" },
  { key: "disbursements.execute", label: "Disburse loans", module: "disbursement", level: "edit", sensitive: true },
  { key: "loans.cancel", label: "Cancel approved loans", module: "disbursement", level: "edit", sensitive: true },
  { key: "repayments.post", label: "Post repayments", module: "repayments", level: "edit" },
  { key: "repayments.reverse", label: "Reverse repayments", module: "repayments", level: "edit", sensitive: true },
  { key: "repayments.payoff", label: "Quote and post payoff", module: "repayments", level: "edit" },
  { key: "repayments.due.view", label: "View due and overdue repayments", module: "repayments", level: "view" },
  { key: "repayments.reminders.send", label: "Send repayment reminders", module: "repayments", level: "edit" },
  { key: "collections.view", label: "View collections", module: "collections", level: "view" },
  { key: "collections.manage", label: "Log collection activities and PTP", module: "collections", level: "edit" },
  { key: "collections.delinquency.run", label: "Run delinquency evaluation", module: "collections", level: "edit" },
  { key: "waivers.request", label: "Request penalty waivers", module: "collections", level: "edit" },
  { key: "loans.restructure", label: "Restructure loans", module: "collections", level: "edit", sensitive: true },
  { key: "loans.writeoff", label: "Write off loans", module: "collections", level: "edit", sensitive: true },
  { key: "approvals.view", label: "View maker-checker queue", module: "governance", level: "view" },
  { key: "approvals.decide", label: "Approve maker-checker requests", module: "governance", level: "edit", sensitive: true },
  { key: "audit.view", label: "View audit trail", module: "governance", level: "view" },
  { key: "reports.view", label: "View reports and statements", module: "reports", level: "view" },
  // Drill-down into the records behind each portfolio report figure, one permission per report widget (see drilldown.ts).
  { key: "reports.drilldown.kpis", label: "Drill into portfolio report KPI tiles", module: "reports", level: "view" },
  { key: "reports.drilldown.status", label: "Drill into report loan counts by status", module: "reports", level: "view" },
  { key: "reports.drilldown.aging", label: "Drill into report aging buckets", module: "reports", level: "view" },
  { key: "reports.drilldown.monthly", label: "Drill into report monthly disbursements and collections", module: "reports", level: "view" },
  { key: "investments.view", label: "View investors and investments", module: "investments", level: "view" },
  { key: "investments.manage", label: "Book investments, payouts, rollovers and liquidations", module: "investments", level: "edit", sensitive: true },
  { key: "finance.view", label: "View financial statements and registers", module: "finance", level: "view" },
  { key: "finance.manage", label: "Record expenses, income, bank balances, placements and fixed assets", module: "finance", level: "edit", sensitive: true },
  { key: "migration.import", label: "Import legacy loan and investment registers", module: "admin", level: "edit", sensitive: true },
  { key: "rules.manage", label: "Change business rules", module: "admin", level: "edit", sensitive: true },
  { key: "workflows.manage", label: "Configure approval workflows", module: "admin", level: "edit", sensitive: true },
  { key: "products.view", label: "View loan products", module: "admin", level: "view" },
  { key: "products.manage", label: "Create and edit loan products", module: "admin", level: "edit", sensitive: true },
  { key: "config.manage", label: "Manage lookups and parameters", module: "admin", level: "edit", sensitive: true },
  { key: "bureau.configure", label: "Configure credit bureau connector", module: "admin", level: "edit", sensitive: true },
  { key: "roles.manage", label: "Manage roles, permissions and limits", module: "admin", level: "edit", sensitive: true },
  { key: "users.manage", label: "Manage users", module: "admin", level: "edit", sensitive: true },
  { key: "brand.manage", label: "Manage brand settings", module: "admin", level: "edit" },
  // Borrower self-service: only effective for sign-ins linked to a borrower record, and only for that record.
  { key: "portal.access", label: "Use the borrower self-service portal", module: "portal", level: "view" },
  { key: "portal.applications.create", label: "Apply for loans (own record)", module: "portal", level: "edit" },
  { key: "portal.documents.upload", label: "Upload KYC documents (own record)", module: "portal", level: "edit" },
  { key: "portal.repayments.initiate", label: "Initiate repayments (own loans)", module: "portal", level: "edit" },
  // Every shipped role holds it: the manual is for every signed-in user, filtered to what their role may do.
  { key: "help.manual.view", label: "Read the user manual and download it as PDF", module: "help", level: "view" },
  { key: "notifications.inbox.view", label: "Receive and read in-app notifications", module: "help", level: "view" },
  { key: "notifications.outbox.retry", label: "Resend failed e-mail and SMS notifications", module: "admin", level: "edit", sensitive: true },
] as const;

export type PermissionKey = (typeof permissions)[number]["key"];

export const allPermissionKeys: string[] = permissions.map((p) => p.key);

/** The role that always holds every permission and cannot be deactivated (rule roles.superuserRole). */
export function superuserRoleId(config: Config): string {
  return ruleText(config, "roles.superuserRole");
}

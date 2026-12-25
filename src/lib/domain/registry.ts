/**
 * Command registry: the single list of state-changing operations, by name. The frontend calls commands by
 * name (`run("postRepayment", loanId, input)`); in mock mode they run in the browser store, in API mode the
 * backend executes the same function from this registry (`POST /api/v1/commands/:name`).
 */
import * as cmd from "./commands";
import * as identity from "./identity";
import * as portal from "./portal";
import * as reminders from "./reminders";
import * as tr from "./treasury";

function runEligibility(ctx: cmd.Ctx, loanId: string, opts: { forceFreshBureau?: boolean } = {}): cmd.CommandResult {
  const ev = cmd.runEligibility(ctx, loanId, "MANUAL", opts);
  return { message: `Manual eligibility evaluation: ${ev.overall}.` };
}

function bureauCheck(ctx: cmd.Ctx, borrowerId: string, opts: { loanId?: string } = {}): cmd.CommandResult & { reportId: string; reused: boolean } {
  const { report, reused } = cmd.bureauCheck(ctx, borrowerId, { trigger: "MANUAL", loanId: opts.loanId, forceFresh: true });
  return { message: report.status === "SUCCESS" ? `Credit score ${report.score} (${report.bureauName}).` : "Bureau unavailable — pending retry.", reportId: report.id, reused };
}

/** User-triggered delinquency run; never exposes the internal `system` bypass of the permission check. */
function evaluateDelinquency(ctx: cmd.Ctx): cmd.CommandResult {
  return cmd.evaluateDelinquency(ctx);
}

/** User-triggered reminder run; never exposes the internal `system` bypass of the permission and on/off checks. */
function runRepaymentReminders(ctx: cmd.Ctx): cmd.CommandResult {
  return reminders.runRepaymentReminders(ctx);
}

/** Moving the business date ends the day: delinquency is evaluated, then the day's automatic reminders go out. */
function setBusinessDate(ctx: cmd.Ctx, date: string): cmd.CommandResult {
  const result = cmd.setBusinessDate(ctx, date);
  const sent = reminders.runRepaymentReminders(ctx, { system: true });
  return sent.sent ? { message: `${result.message} ${sent.message}` } : result;
}

export const commandRegistry = {
  // Borrowers & KYC
  createBorrower: cmd.createBorrower,
  uploadBorrowerDocument: cmd.uploadBorrowerDocument,
  setDocumentStatus: cmd.setDocumentStatus,
  updateBorrower: cmd.updateBorrower,
  overrideRiskTier: cmd.overrideRiskTier,
  bureauCheck,
  // Products
  saveProduct: cmd.saveProduct,
  activateProduct: cmd.activateProduct,
  deactivateProduct: cmd.deactivateProduct,
  // Origination & underwriting
  createApplication: cmd.createApplication,
  submitApplication: cmd.submitApplication,
  startReview: cmd.startReview,
  runEligibility,
  signOffEligibility: cmd.signOffEligibility,
  addCollateral: cmd.addCollateral,
  setCollateralVerification: cmd.setCollateralVerification,
  decideApplication: cmd.decideApplication,
  updateApplication: cmd.updateApplication,
  uploadLoanDocument: cmd.uploadLoanDocument,
  setLoanDocumentStatus: cmd.setLoanDocumentStatus,
  retryBureauCheck: cmd.retryBureauCheck,
  satisfyApprovalCondition: cmd.satisfyApprovalCondition,
  // Disbursement & servicing
  disburse: cmd.disburse,
  cancelLoan: cmd.cancelLoan,
  postRepayment: cmd.postRepayment,
  reverseRepayment: cmd.reverseRepayment,
  requestPenaltyWaiver: cmd.requestPenaltyWaiver,
  logCollectionActivity: cmd.logCollectionActivity,
  recordPromise: cmd.recordPromise,
  escalateLoan: cmd.escalateLoan,
  restructureLoan: cmd.restructureLoan,
  writeOffLoan: cmd.writeOffLoan,
  evaluateDelinquency,
  sendRepaymentReminder: reminders.sendRepaymentReminder,
  runRepaymentReminders,
  securityDepositAction: tr.securityDepositAction,
  // Approvals
  decideRequest: cmd.decideRequest,
  // Configuration
  updateSettings: cmd.updateSettings,
  setBusinessDate,
  upsertLookup: cmd.upsertLookup,
  saveAgingBuckets: cmd.saveAgingBuckets,
  setWorkflowEnabled: cmd.setWorkflowEnabled,
  setMakerChecker: cmd.setWorkflowEnabled,
  saveWorkflow: cmd.saveWorkflow,
  setRule: cmd.setRule,
  saveKycRequirement: cmd.saveKycRequirement,
  saveNotificationTemplate: cmd.saveNotificationTemplate,
  saveWhatsAppTemplate: cmd.saveWhatsAppTemplate,
  saveBureauProfile: cmd.saveBureauProfile,
  saveRole: cmd.saveRole,
  // Users
  createUser: identity.createUser,
  updateUser: identity.updateUser,
  setUserStatus: identity.setUserStatus,
  // Investments
  createInvestor: tr.createInvestor,
  bookInvestment: tr.bookInvestment,
  recordInvestmentPayout: tr.recordInvestmentPayout,
  liquidateInvestment: tr.liquidateInvestment,
  rolloverInvestment: tr.rolloverInvestment,
  // Finance
  recordFinanceEntry: tr.recordFinanceEntry,
  reverseFinanceEntry: tr.reverseFinanceEntry,
  recordPlacement: tr.recordPlacement,
  closePlacement: tr.closePlacement,
  recordFixedAsset: tr.recordFixedAsset,
  disposeFixedAsset: tr.disposeFixedAsset,
  // Migration
  importLegacyLoan: tr.importLegacyLoan,
  importLegacyInvestment: tr.importLegacyInvestment,
  // Borrower self-service (own record only) and the operations side of borrower-initiated payments
  portalCreateApplication: portal.portalCreateApplication,
  portalSubmitApplication: portal.portalSubmitApplication,
  portalUploadDocument: portal.portalUploadDocument,
  initiateRepayment: portal.initiateRepayment,
  confirmPaymentInstruction: portal.confirmPaymentInstruction,
  rejectPaymentInstruction: portal.rejectPaymentInstruction,
} as const;

export type CommandRegistry = typeof commandRegistry;
export type CommandName = keyof CommandRegistry;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Rest<F> = F extends (ctx: cmd.Ctx, ...args: infer A) => any ? A : never;
export type CommandArgs<K extends CommandName> = Rest<CommandRegistry[K]>;
export type CommandReturn<K extends CommandName> = ReturnType<CommandRegistry[K]>;

export function isCommandName(name: string): name is CommandName {
  return Object.prototype.hasOwnProperty.call(commandRegistry, name);
}

/** Executes a registered command by name (used by the browser store and the API). */
export function executeCommand<K extends CommandName>(ctx: cmd.Ctx, name: K, args: CommandArgs<K>): CommandReturn<K> {
  const fn = commandRegistry[name] as (ctx: cmd.Ctx, ...a: unknown[]) => CommandReturn<K>;
  return fn(ctx, ...(args as unknown[]));
}

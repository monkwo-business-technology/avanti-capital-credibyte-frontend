/**
 * Command registry: the single list of state-changing operations, by name. The frontend calls commands by
 * name (`run("postRepayment", loanId, input)`); in mock mode they run in the browser store, in API mode the
 * backend executes the same function from this registry (`POST /api/v1/commands/:name`).
 */
import * as cmd from "./commands";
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

export const commandRegistry = {
  // Borrowers & KYC
  createBorrower: cmd.createBorrower,
  uploadBorrowerDocument: cmd.uploadBorrowerDocument,
  setDocumentStatus: cmd.setDocumentStatus,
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
  // Disbursement & servicing
  disburse: cmd.disburse,
  cancelLoan: cmd.cancelLoan,
  postRepayment: cmd.postRepayment,
  reverseRepayment: cmd.reverseRepayment,
  requestPenaltyWaiver: cmd.requestPenaltyWaiver,
  logCollectionActivity: cmd.logCollectionActivity,
  recordPromise: cmd.recordPromise,
  restructureLoan: cmd.restructureLoan,
  writeOffLoan: cmd.writeOffLoan,
  evaluateDelinquency,
  securityDepositAction: tr.securityDepositAction,
  // Approvals
  decideRequest: cmd.decideRequest,
  // Configuration
  updateSettings: cmd.updateSettings,
  setBusinessDate: cmd.setBusinessDate,
  upsertLookup: cmd.upsertLookup,
  saveAgingBuckets: cmd.saveAgingBuckets,
  setWorkflowEnabled: cmd.setWorkflowEnabled,
  setMakerChecker: cmd.setWorkflowEnabled,
  saveWorkflow: cmd.saveWorkflow,
  setRule: cmd.setRule,
  saveKycRequirement: cmd.saveKycRequirement,
  saveBureauProfile: cmd.saveBureauProfile,
  saveRole: cmd.saveRole,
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

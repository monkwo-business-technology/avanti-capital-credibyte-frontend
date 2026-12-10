/**
 * Borrower self-service (PRD §2.3 Borrower persona). A borrower sign-in is a User linked to one borrower record
 * (`User.borrowerId`) whose role holds `portal.*` permissions. Every command here acts on that record only: it
 * checks the self-service permission and ownership, then runs the same staff command (with a one-off grant) so the
 * same validation, workflow and audit rules apply. Borrower-initiated payments never post directly: they become
 * payment instructions that operations confirm (posting through the normal waterfall) or reject.
 */
import * as cmd from "./commands";
import type { Ctx, CommandResult } from "./commands";
import type { Borrower, IsoDate, Loan, Minor, PaymentInstruction } from "./types";

/** The borrower record the signed-in user acts for, or a refusal. */
export function ownBorrower(ctx: Ctx, permission: string, action: string): Borrower {
  cmd.guard(ctx, permission, action, "Borrower", ctx.actor.borrowerId ?? "-");
  const borrower = ctx.actor.borrowerId ? ctx.db.borrowers.find((b) => b.id === ctx.actor.borrowerId) : undefined;
  if (!borrower) cmd.block(ctx, action, "Borrower", ctx.actor.borrowerId ?? "-", undefined, "This sign-in is not linked to a borrower record.");
  if (borrower.status !== "ACTIVE") cmd.block(ctx, action, "Borrower", borrower.id, borrower.ref, "Your borrower record is not active.");
  return borrower;
}

/** A loan of the signed-in borrower, or a refusal (other borrowers' loans are reported as not found). */
export function ownLoan(ctx: Ctx, permission: string, action: string, loanId: string): Loan {
  const borrower = ownBorrower(ctx, permission, action);
  const loan = ctx.db.loans.find((l) => l.id === loanId && l.borrowerId === borrower.id);
  if (!loan) cmd.block(ctx, action, "Loan", loanId, undefined, "Loan not found.");
  return loan;
}

/** Runs a staff command for the borrower's own record, granting only the named permissions for this call. */
function delegated(ctx: Ctx, grants: string[]): Ctx {
  return { ...ctx, grants };
}

export type PortalApplicationInput = { productId: string; amount: Minor; tenure: number; purpose: string };

/** Borrower applies for a loan on their own record (saved as draft, or submitted straight away). */
export function portalCreateApplication(ctx: Ctx, input: PortalApplicationInput, submit: boolean): CommandResult {
  const borrower = ownBorrower(ctx, "portal.applications.create", "APPLICATION_CREATE");
  return cmd.createApplication(delegated(ctx, ["applications.create"]), { ...input, borrowerId: borrower.id }, submit);
}

/** Borrower submits their own draft or returned application. */
export function portalSubmitApplication(ctx: Ctx, loanId: string): CommandResult {
  const loan = ownLoan(ctx, "portal.applications.create", "APPLICATION_SUBMIT", loanId);
  return cmd.submitApplication(delegated(ctx, ["applications.create"]), loan.id);
}

/** Borrower uploads a KYC document to their own record (verification stays with staff). */
export function portalUploadDocument(ctx: Ctx, doc: { typeCode: string; fileName: string; size: number } & cmd.StoredFile): CommandResult {
  const borrower = ownBorrower(ctx, "portal.documents.upload", "KYC_DOCUMENT_UPLOAD");
  return cmd.uploadBorrowerDocument(delegated(ctx, ["borrowers.documents.upload"]), borrower.id, doc);
}

export type PaymentInstructionInput = { amount: Minor; method: string; reference: string; date?: IsoDate };

/** Borrower initiates a repayment on their own servicing loan: recorded as pending until operations confirms it. */
export function initiateRepayment(ctx: Ctx, loanId: string, input: PaymentInstructionInput): CommandResult {
  const loan = ownLoan(ctx, "portal.repayments.initiate", "REPAYMENT_INITIATED", loanId);
  if (!cmd.isServicing(loan)) throw new cmd.DomainError(`Repayments can only be made on loans in repayment (current: ${loan.status}).`);
  if (!(input.amount > 0)) throw new cmd.DomainError("Enter an amount greater than zero.");
  if (!ctx.db.config.lookups.paymentMethods.some((m) => m.code === input.method && m.status === "ACTIVE")) throw new cmd.DomainError("Select a payment method.");
  const reference = input.reference.trim();
  if (!reference) throw new cmd.DomainError("Enter the payment reference from your bank or payment channel.");
  const same = (r: string) => r.toLowerCase() === reference.toLowerCase();
  const pending = (loan.paymentInstructions ?? []).some((p) => p.status !== "REJECTED" && same(p.reference));
  const posted = ctx.db.loans.some((l) => l.repayments.some((r) => same(r.reference)));
  if (pending || posted) cmd.block(ctx, "REPAYMENT_INITIATED", "Loan", loan.id, loan.ref, `Payment reference ${reference} has already been used.`);
  const instruction: PaymentInstruction = {
    id: cmd.newId(ctx.db, "pin"),
    reference,
    date: input.date ?? cmd.today(ctx.db),
    amount: input.amount,
    method: input.method,
    status: "PENDING",
    initiatedBy: ctx.actor.name,
    initiatedById: ctx.actor.id,
    initiatedAt: ctx.now,
  };
  loan.paymentInstructions = [instruction, ...(loan.paymentInstructions ?? [])];
  cmd.audit(ctx, {
    action: "REPAYMENT_INITIATED",
    entityType: "Loan",
    entityId: loan.id,
    entityLabel: loan.ref,
    summary: `Borrower initiated payment ${reference} of ${cmd.formatMoney(ctx.db.config, input.amount)} (${cmd.lookupLabel(ctx.db.config, "paymentMethods", input.method)}); awaiting confirmation`,
  });
  return { message: `Payment ${reference} received and awaiting confirmation.`, pending: true, id: instruction.id };
}

function pendingInstruction(loan: Loan, instructionId: string): PaymentInstruction {
  const p = loan.paymentInstructions?.find((x) => x.id === instructionId);
  if (!p) throw new cmd.DomainError("Payment instruction not found.");
  if (p.status !== "PENDING") throw new cmd.DomainError(`This payment instruction is already ${p.status.toLowerCase()}.`);
  return p;
}

/** Operations confirms a borrower-initiated payment: it is posted as a repayment through the configured waterfall. */
export function confirmPaymentInstruction(ctx: Ctx, loanId: string, instructionId: string): CommandResult {
  const loan = cmd.getLoan(ctx.db, loanId);
  cmd.guard(ctx, "repayments.post", "REPAYMENT_INSTRUCTION_CONFIRMED", "Loan", loan.id, loan.ref);
  const p = pendingInstruction(loan, instructionId);
  const posted = cmd.postRepayment(ctx, loan.id, { date: p.date, amount: p.amount, method: p.method, reference: p.reference });
  Object.assign(p, { status: "CONFIRMED", decidedBy: ctx.actor.name, decidedAt: ctx.now, repaymentId: posted.id });
  cmd.audit(ctx, { action: "REPAYMENT_INSTRUCTION_CONFIRMED", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Borrower payment ${p.reference} confirmed and posted` });
  return { message: `Payment ${p.reference} confirmed and posted.`, id: posted.id };
}

/** Operations rejects a borrower-initiated payment (e.g. funds not received), with a mandatory reason. */
export function rejectPaymentInstruction(ctx: Ctx, loanId: string, instructionId: string, reason: string): CommandResult {
  const loan = cmd.getLoan(ctx.db, loanId);
  cmd.guard(ctx, "repayments.post", "REPAYMENT_INSTRUCTION_REJECTED", "Loan", loan.id, loan.ref);
  const p = pendingInstruction(loan, instructionId);
  const text = cmd.requireReason(ctx, reason, "rejection");
  Object.assign(p, { status: "REJECTED", decidedBy: ctx.actor.name, decidedAt: ctx.now, rejectionReason: text });
  cmd.audit(ctx, { action: "REPAYMENT_INSTRUCTION_REJECTED", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Borrower payment ${p.reference} rejected`, reason: text });
  return { message: `Payment ${p.reference} rejected.` };
}

/** Pending borrower-initiated payments across all loans (operations queue). */
export function pendingPaymentInstructions(loans: Loan[]): { loan: Loan; instruction: PaymentInstruction }[] {
  return loans.flatMap((loan) => (loan.paymentInstructions ?? []).filter((p) => p.status === "PENDING").map((instruction) => ({ loan, instruction })));
}

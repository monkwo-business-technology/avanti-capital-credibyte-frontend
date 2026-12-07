/**
 * Application commands: every state change in the loan lifecycle. Each command checks permissions,
 * validates against configuration, applies maker-checker policy and writes the audit trail.
 * The same contract will be served by the backend API; the demo runs it in the browser.
 */
import { daysBetween } from "./dates";
import { evaluateEligibility } from "./eligibility";
import { computePosition, payoffQuote, penaltyFor, type LoanPosition } from "./ledger";
import { percentOf, toMajor, toMinor } from "./money";
import { ruleText } from "./rules";
import { canDecide, currentStep, instantiateSteps, recordDecision, remainingSteps, validateWorkflow, workflowFor } from "./workflow";
import { buildSchedule, frequencyMeta, upfrontFees } from "./schedule";
import type {
  AgingBucket,
  AuditEntry,
  Borrower,
  BureauProfile,
  BureauReport,
  Collateral,
  Config,
  Db,
  EligibilityEvaluation,
  IsoDate,
  IsoDateTime,
  KycRequirement,
  Loan,
  LoanProduct,
  LookupCategory,
  LookupItem,
  RequestDecision,
  WorkflowAction,
  WorkflowDefinition,
  Minor,
  PendingRequest,
  Repayment,
  Role,
  RuleOutcome,
  Schedule,
  SystemSettings,
  User,
} from "./types";

export class DomainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DomainError";
  }
}

export type Ctx = {
  db: Db;
  actor: User;
  now: IsoDateTime;
  /** Audit entries for blocked attempts; kept even when the command fails. */
  blocked: AuditEntry[];
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function roleOf(db: Db, user: User): Role | undefined {
  return db.roles.find((r) => r.id === user.roleId);
}

export function hasPermission(db: Db, user: User, permission: string): boolean {
  const role = roleOf(db, user);
  return !!role && role.status === "ACTIVE" && user.status === "ACTIVE" && role.permissions.includes(permission);
}

export function nextSeq(db: Db, key: string): number {
  db.seq[key] = (db.seq[key] ?? 0) + 1;
  return db.seq[key];
}

export function newId(db: Db, prefix: string): string {
  return `${prefix}_${nextSeq(db, `id:${prefix}`).toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

export function audit(ctx: Ctx, entry: Omit<AuditEntry, "id" | "at" | "actorId" | "actorName" | "actorRole" | "outcome"> & { outcome?: AuditEntry["outcome"] }) {
  const role = roleOf(ctx.db, ctx.actor);
  const full: AuditEntry = {
    id: newId(ctx.db, "aud"),
    at: ctx.now,
    actorId: ctx.actor.id,
    actorName: ctx.actor.name,
    actorRole: role?.name ?? ctx.actor.roleId,
    outcome: "SUCCESS",
    ...entry,
  };
  ctx.db.audit.unshift(full);
  return full;
}

/** Records a blocked attempt (kept even though the command fails) and throws. */
export function block(ctx: Ctx, action: string, entityType: string, entityId: string, entityLabel: string | undefined, message: string): never {
  const role = roleOf(ctx.db, ctx.actor);
  ctx.blocked.push({
    id: `aud_blk_${ctx.blocked.length}_${Date.now().toString(36)}`,
    at: ctx.now,
    actorId: ctx.actor.id,
    actorName: ctx.actor.name,
    actorRole: role?.name ?? ctx.actor.roleId,
    action,
    entityType,
    entityId,
    entityLabel,
    summary: `Blocked: ${message}`,
    outcome: "BLOCKED",
  });
  throw new DomainError(message);
}

export function guard(ctx: Ctx, permission: string, action: string, entityType = "System", entityId = "-", entityLabel?: string) {
  if (!hasPermission(ctx.db, ctx.actor, permission)) {
    block(ctx, action, entityType, entityId, entityLabel, `Your role does not have the "${permission}" permission.`);
  }
}

export function requireReason(ctx: Ctx, reason: string | undefined, what: string): string {
  const text = (reason ?? "").trim();
  if (text.length < ctx.db.config.settings.minReasonLength) {
    throw new DomainError(`A ${what} reason of at least ${ctx.db.config.settings.minReasonLength} characters is required.`);
  }
  return text;
}

export function today(db: Db): IsoDate {
  return db.config.settings.businessDate;
}

export function lookupLabel(config: Config, category: LookupCategory, code: string | undefined): string {
  if (!code) return "—";
  return config.lookups[category].find((l) => l.code === code)?.label ?? code;
}

export function formatMoney(config: Config, minor: Minor): string {
  const { minorUnits, locale, currencySymbol } = config.settings;
  const value = minor / 10 ** minorUnits;
  return `${currencySymbol}${value.toLocaleString(locale, { minimumFractionDigits: minorUnits, maximumFractionDigits: minorUnits })}`;
}

export function getLoan(db: Db, id: string): Loan {
  const loan = db.loans.find((l) => l.id === id);
  if (!loan) throw new DomainError("Loan not found.");
  return loan;
}

export function getBorrower(db: Db, id: string): Borrower {
  const b = db.borrowers.find((x) => x.id === id);
  if (!b) throw new DomainError("Borrower not found.");
  return b;
}

export function getProduct(db: Db, id: string): LoanProduct {
  const p = db.products.find((x) => x.id === id);
  if (!p) throw new DomainError("Loan product not found.");
  return p;
}

export function activeSchedule(loan: Loan): Schedule | undefined {
  return loan.schedules[loan.schedules.length - 1];
}

export function positionOf(db: Db, loan: Loan, asOf?: IsoDate): LoanPosition | undefined {
  const schedule = activeSchedule(loan);
  if (!schedule) return undefined;
  return computePosition(schedule, loan.repayments, {
    waterfall: loan.terms.waterfall,
    gracePeriodDays: loan.terms.gracePeriodDays,
    asOf: asOf ?? today(db),
    roundingMode: db.config.settings.roundingMode,
  });
}

export const servicingStatuses = ["ACTIVE", "DELINQUENT", "RESTRUCTURED"] as const;
export const isServicing = (loan: Loan) => (servicingStatuses as readonly string[]).includes(loan.status);

export function agingBucketFor(config: Config, dpd: number): AgingBucket | undefined {
  return [...config.agingBuckets].sort((a, b) => a.minDpd - b.minDpd).find((b) => dpd >= b.minDpd && (b.maxDpd === null || dpd <= b.maxDpd));
}

/** Re-derives repayment allocations and the servicing status from the ledger. */
export function refreshLoan(ctx: Ctx, loan: Loan) {
  const pos = positionOf(ctx.db, loan);
  if (!pos || !loan.disbursement) return;
  for (const r of loan.repayments) {
    const a = pos.allocations[r.id];
    if (a) r.allocation = a;
  }
  if (!isServicing(loan) && loan.status !== "CLOSED") return;
  const before = loan.status;
  const restructured = loan.schedules.some((s) => s.reason.startsWith("Restructure"));
  let next = loan.status;
  if (pos.settled) next = "CLOSED";
  else if (pos.overdueAmount > 0) next = "DELINQUENT";
  else next = restructured ? "RESTRUCTURED" : "ACTIVE";
  if (next !== before) {
    loan.status = next;
    if (next === "CLOSED") loan.closedAt = ctx.now;
    else loan.closedAt = undefined;
    audit(ctx, {
      action: "LOAN_STATUS_CHANGED",
      entityType: "Loan",
      entityId: loan.id,
      entityLabel: loan.ref,
      summary: `Loan status changed from ${before} to ${next}`,
      changes: [{ field: "status", before, after: next }],
    });
  }
}

export function workflowEnabled(db: Db, action: WorkflowAction): boolean {
  return !!workflowFor(db.config, action);
}

type NewRequest = Omit<PendingRequest, "id" | "makerId" | "makerName" | "createdAt" | "status" | "steps" | "workflowId" | "workflowVersion">;

/**
 * Routes an operation through its approval workflow. Returns the new request, or null when no workflow step
 * applies to this context (e.g. every step's condition is false) — the caller then applies the change directly.
 */
export function queueRequest(ctx: Ctx, req: NewRequest, maker?: { id: string; name: string }): PendingRequest | null {
  const def = workflowFor(ctx.db.config, req.action);
  if (!def) return null;
  const pending = ctx.db.requests.find((r) => r.status === "PENDING" && r.action === req.action && r.entityId === req.entityId);
  if (pending) throw new DomainError("A request for this action is already awaiting approval.");
  const steps = instantiateSteps(def, req.context ?? {}, ctx.now);
  if (!steps.some((s) => s.status === "current")) return null;
  const full: PendingRequest = {
    id: newId(ctx.db, "req"),
    makerId: maker?.id ?? ctx.actor.id,
    makerName: maker?.name ?? ctx.actor.name,
    createdAt: ctx.now,
    status: "PENDING",
    workflowId: def.id,
    workflowVersion: def.version,
    steps,
    ...req,
  };
  ctx.db.requests.unshift(full);
  const applicable = steps.filter((s) => s.status !== "skipped");
  audit(ctx, {
    action: `${req.action}_REQUESTED`,
    entityType: req.entityType,
    entityId: req.entityId,
    entityLabel: req.entityLabel,
    summary: `${req.summary} — routed to "${def.name}" (${applicable.map((s) => s.name).join(" → ")})`,
    reason: typeof req.payload.reason === "string" ? req.payload.reason : undefined,
  });
  return full;
}

/** Handlers that apply an approved request, registered by the modules that own the action. */
export const requestAppliers: Partial<Record<WorkflowAction, (ctx: Ctx, req: PendingRequest) => CommandResult>> = {};

/** Handlers for a rejected / returned request (undo provisional state). */
export const requestRejecters: Partial<Record<WorkflowAction, (ctx: Ctx, req: PendingRequest, outcome: "REJECTED" | "RETURNED", reason?: string) => void>> = {};

export const major = (db: Db, minor: Minor) => toMajor(minor, db.config.settings.minorUnits);

export type CommandResult = { message: string; pending?: boolean; id?: string };

// ---------------------------------------------------------------------------
// Borrowers & KYC (Module 2)
// ---------------------------------------------------------------------------

export type BorrowerInput = Omit<Borrower, "id" | "ref" | "kycStatus" | "status" | "documents" | "createdAt" | "createdBy">;

export function createBorrower(ctx: Ctx, input: BorrowerInput): CommandResult {
  guard(ctx, "borrowers.create", "BORROWER_CREATE", "Borrower");
  const primaryId = input.primaryId.trim();
  if (!primaryId) throw new DomainError("Primary identification number is required.");
  if (ctx.db.borrowers.some((b) => b.primaryId.toLowerCase() === primaryId.toLowerCase())) {
    block(ctx, "BORROWER_CREATE", "Borrower", primaryId, primaryId, `A borrower with primary ID "${primaryId}" already exists.`);
  }
  const s = ctx.db.config.settings;
  const borrower: Borrower = {
    ...input,
    primaryId,
    id: newId(ctx.db, "bor"),
    ref: `${s.borrowerRefPrefix}${String(nextSeq(ctx.db, "borrowerRef")).padStart(6, "0")}`,
    kycStatus: "PENDING",
    status: "ACTIVE",
    documents: [],
    createdAt: ctx.now,
    createdBy: ctx.actor.name,
  };
  ctx.db.borrowers.unshift(borrower);
  audit(ctx, { action: "BORROWER_CREATED", entityType: "Borrower", entityId: borrower.id, entityLabel: borrower.ref, summary: `Registered borrower ${borrower.name} (${borrower.ref})` });
  return { message: `Borrower ${borrower.ref} created with KYC status Pending.`, id: borrower.id };
}

export function uploadBorrowerDocument(ctx: Ctx, borrowerId: string, doc: { typeCode: string; fileName: string; size: number }): CommandResult {
  const b = getBorrower(ctx.db, borrowerId);
  guard(ctx, "borrowers.documents.upload", "KYC_DOCUMENT_UPLOAD", "Borrower", b.id, b.ref);
  b.documents.push({ id: newId(ctx.db, "doc"), ...doc, status: "PENDING", uploadedAt: ctx.now, uploadedBy: ctx.actor.name });
  audit(ctx, { action: "KYC_DOCUMENT_UPLOADED", entityType: "Borrower", entityId: b.id, entityLabel: b.ref, summary: `Uploaded ${lookupLabel(ctx.db.config, "documentTypes", doc.typeCode)} (${doc.fileName})` });
  recomputeKyc(ctx, b);
  return { message: "Document uploaded." };
}

export function requiredDocuments(config: Config, borrowerType: string): string[] {
  return config.kycRequirements.find((k) => k.borrowerType === borrowerType)?.documentTypes ?? [];
}

function recomputeKyc(ctx: Ctx, b: Borrower) {
  const required = requiredDocuments(ctx.db.config, b.type);
  const latest = (type: string) => [...b.documents].reverse().find((d) => d.typeCode === type);
  let next: Borrower["kycStatus"];
  if (required.length > 0 && required.every((t) => latest(t)?.status === "VERIFIED")) next = "VERIFIED";
  else if (required.some((t) => latest(t)?.status === "REJECTED")) next = "REJECTED";
  else if (required.some((t) => latest(t)?.status === "EXPIRED")) next = "EXPIRED";
  else next = "PENDING";
  if (next !== b.kycStatus) {
    const before = b.kycStatus;
    b.kycStatus = next;
    audit(ctx, { action: "KYC_STATUS_CHANGED", entityType: "Borrower", entityId: b.id, entityLabel: b.ref, summary: `KYC status changed to ${next}`, changes: [{ field: "kycStatus", before, after: next }] });
  }
}

export function setDocumentStatus(ctx: Ctx, borrowerId: string, documentId: string, status: "VERIFIED" | "REJECTED" | "EXPIRED", note?: string): CommandResult {
  const b = getBorrower(ctx.db, borrowerId);
  guard(ctx, "borrowers.kyc.verify", "KYC_DOCUMENT_VERIFY", "Borrower", b.id, b.ref);
  const d = b.documents.find((x) => x.id === documentId);
  if (!d) throw new DomainError("Document not found.");
  if (status === "REJECTED") requireReason(ctx, note, "rejection");
  const before = d.status;
  d.status = status;
  d.verifiedBy = ctx.actor.name;
  d.verifiedAt = ctx.now;
  d.note = note;
  audit(ctx, {
    action: "KYC_DOCUMENT_STATUS",
    entityType: "Borrower",
    entityId: b.id,
    entityLabel: b.ref,
    summary: `${lookupLabel(ctx.db.config, "documentTypes", d.typeCode)} marked ${status}`,
    changes: [{ field: "documentStatus", before, after: status }],
    reason: note,
  });
  recomputeKyc(ctx, b);
  return { message: `Document marked ${status.toLowerCase()}. KYC status: ${b.kycStatus.toLowerCase()}.` };
}

export type BorrowerExposure = {
  activePrincipal: Minor;
  overdue: Minor;
  activeCount: number;
  pastCount: number;
  latestBureau?: BureauReport;
};

export function borrowerExposure(db: Db, borrowerId: string): BorrowerExposure {
  const loans = db.loans.filter((l) => l.borrowerId === borrowerId);
  let activePrincipal = 0;
  let overdue = 0;
  let activeCount = 0;
  for (const l of loans.filter(isServicing)) {
    const pos = positionOf(db, l);
    activePrincipal += pos?.principalOutstanding ?? 0;
    overdue += pos?.overdueAmount ?? 0;
    activeCount += 1;
  }
  const pastCount = loans.filter((l) => l.status === "CLOSED" || l.status === "WRITTEN_OFF").length;
  const latestBureau = db.bureauReports.filter((r) => r.borrowerId === borrowerId).sort((a, b) => b.inquiredAt.localeCompare(a.inquiredAt))[0];
  return { activePrincipal, overdue, activeCount, pastCount, latestBureau };
}

// ---------------------------------------------------------------------------
// Loan products (Module 3)
// ---------------------------------------------------------------------------

export function validateProduct(config: Config, p: LoanProduct): string[] {
  const errors: string[] = [];
  if (!p.code.trim()) errors.push("Product code is required.");
  if (!p.name.trim()) errors.push("Product name is required.");
  if (p.principalMin > p.principalMax) errors.push("Minimum principal cannot exceed maximum principal.");
  if (p.tenureMin > p.tenureMax) errors.push("Minimum tenure cannot exceed maximum tenure.");
  if (p.principalMin <= 0) errors.push("Minimum principal must be greater than zero.");
  if (p.tenureMin <= 0) errors.push("Minimum tenure must be at least one period.");
  if (p.annualRate < 0) errors.push("Interest rate cannot be negative.");
  if (p.gracePeriodDays < 0) errors.push("Grace period cannot be negative.");
  if (new Set(p.waterfall).size !== 4) errors.push("Allocation waterfall must order penalty, fee, interest and principal exactly once.");
  if (!config.lookups.repaymentFrequencies.some((f) => f.code === p.frequency)) errors.push("Select a configured repayment frequency.");
  if (!config.lookups.interestMethods.some((m) => m.code === p.interestMethod)) errors.push("Select a configured interest method.");
  const e = p.eligibility;
  if (e.minAge !== null && e.maxAge !== null && e.minAge > e.maxAge) errors.push("Minimum age cannot exceed maximum age.");
  return errors;
}

export function saveProduct(ctx: Ctx, product: LoanProduct): CommandResult {
  guard(ctx, "products.manage", "PRODUCT_SAVE", "LoanProduct", product.id || "new", product.code);
  const errors = validateProduct(ctx.db.config, product);
  if (errors.length) throw new DomainError(errors.join(" "));
  if (ctx.db.products.some((p) => p.code.toLowerCase() === product.code.toLowerCase() && p.id !== product.id)) {
    throw new DomainError(`Product code "${product.code}" is already in use.`);
  }
  const existing = ctx.db.products.find((p) => p.id === product.id);
  if (existing) {
    const changes = diff(existing, product, ["name", "annualRate", "principalMin", "principalMax", "tenureMin", "tenureMax", "gracePeriodDays", "frequency", "interestMethod"]);
    // Status only changes through activation / deactivation (and their approval workflow), never through a save.
    Object.assign(existing, product, { status: existing.status, version: existing.version + 1, updatedAt: ctx.now });
    audit(ctx, {
      action: "PRODUCT_UPDATED",
      entityType: "LoanProduct",
      entityId: existing.id,
      entityLabel: existing.code,
      summary: `Updated product ${existing.code} to version ${existing.version}. Existing loans keep their contracted terms.`,
      changes,
    });
    return { message: `Product ${existing.code} saved (version ${existing.version}).`, id: existing.id };
  }
  const created: LoanProduct = { ...product, id: newId(ctx.db, "prd"), status: "DRAFT", version: 1, updatedAt: ctx.now };
  ctx.db.products.push(created);
  audit(ctx, { action: "PRODUCT_CREATED", entityType: "LoanProduct", entityId: created.id, entityLabel: created.code, summary: `Created product ${created.code} as Draft` });
  return { message: `Product ${created.code} saved as Draft.`, id: created.id };
}

function diff<T extends object>(before: T, after: T, keys: (keyof T)[]) {
  return keys
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => ({ field: String(k), before: String(before[k]), after: String(after[k]) }));
}

export function activateProduct(ctx: Ctx, productId: string): CommandResult {
  const p = getProduct(ctx.db, productId);
  guard(ctx, "products.manage", "PRODUCT_ACTIVATE", "LoanProduct", p.id, p.code);
  if (p.status === "ACTIVE") throw new DomainError("Product is already active.");
  const errors = validateProduct(ctx.db.config, p);
  if (errors.length) throw new DomainError(errors.join(" "));
  if (workflowEnabled(ctx.db, "PRODUCT_ACTIVATION") && queueRequest(ctx, { action: "PRODUCT_ACTIVATION", entityType: "LoanProduct", entityId: p.id, entityLabel: p.code, summary: `Activate product ${p.code} — ${p.name}`, payload: {} })) {
    p.status = "PENDING_ACTIVATION";
    return { message: "Activation submitted for approval.", pending: true };
  }
  return applyProductActivation(ctx, p);
}

function applyProductActivation(ctx: Ctx, p: LoanProduct): CommandResult {
  const before = p.status;
  p.status = "ACTIVE";
  p.updatedAt = ctx.now;
  audit(ctx, { action: "PRODUCT_ACTIVATED", entityType: "LoanProduct", entityId: p.id, entityLabel: p.code, summary: `Product ${p.code} activated`, changes: [{ field: "status", before, after: "ACTIVE" }] });
  return { message: `Product ${p.code} is now active.` };
}

export function deactivateProduct(ctx: Ctx, productId: string): CommandResult {
  const p = getProduct(ctx.db, productId);
  guard(ctx, "products.manage", "PRODUCT_DEACTIVATE", "LoanProduct", p.id, p.code);
  const before = p.status;
  p.status = "INACTIVE";
  audit(ctx, { action: "PRODUCT_DEACTIVATED", entityType: "LoanProduct", entityId: p.id, entityLabel: p.code, summary: `Product ${p.code} deactivated`, changes: [{ field: "status", before, after: "INACTIVE" }] });
  return { message: `Product ${p.code} deactivated.` };
}

// ---------------------------------------------------------------------------
// Origination, credit bureau & eligibility (Module 4)
// ---------------------------------------------------------------------------

export type ApplicationInput = { borrowerId: string; productId: string; amount: Minor; tenure: number; purpose: string; annualRate?: number; accountOfficerId?: string };

export function validateApplication(db: Db, input: ApplicationInput): string[] {
  const errors: string[] = [];
  const product = db.products.find((p) => p.id === input.productId);
  const borrower = db.borrowers.find((b) => b.id === input.borrowerId);
  if (!borrower) errors.push("Select a borrower.");
  if (!product) errors.push("Select a loan product.");
  if (!product) return errors;
  if (product.status !== "ACTIVE") errors.push(`Product ${product.code} is not active.`);
  if (borrower && borrower.type !== product.borrowerType) errors.push(`Product ${product.code} is for ${lookupLabel(db.config, "borrowerTypes", product.borrowerType)} borrowers.`);
  const fmt = (m: Minor) => formatMoney(db.config, m);
  if (input.amount > product.principalMax) errors.push(`Requested principal exceeds the product maximum of ${fmt(product.principalMax)}.`);
  if (input.amount < product.principalMin) errors.push(`Requested principal is below the product minimum of ${fmt(product.principalMin)}.`);
  if (input.tenure > product.tenureMax || input.tenure < product.tenureMin) errors.push(`Tenure must be between ${product.tenureMin} and ${product.tenureMax} installments.`);
  if (!input.purpose) errors.push("Select the loan purpose.");
  if (input.annualRate !== undefined && input.annualRate !== product.annualRate) {
    const min = product.annualRateMin ?? null;
    const max = product.annualRateMax ?? null;
    if (min === null && max === null) errors.push(`Product ${product.code} has a fixed rate of ${product.annualRate}% p.a.`);
    else if ((min !== null && input.annualRate < min) || (max !== null && input.annualRate > max)) errors.push(`Rate must be between ${min ?? "—"}% and ${max ?? "—"}% p.a.`);
  }
  return errors;
}

export function previewSchedule(db: Db, product: Pick<LoanProduct, "frequency" | "interestMethod" | "annualRate" | "fees">, amount: Minor, tenure: number, startDate?: IsoDate) {
  return buildSchedule(db.config, { principal: amount, tenure, startDate: startDate ?? today(db), terms: product });
}

export function createApplication(ctx: Ctx, input: ApplicationInput, submit: boolean): CommandResult {
  guard(ctx, "applications.create", "APPLICATION_CREATE", "Loan");
  const errors = validateApplication(ctx.db, input);
  if (errors.length) block(ctx, "APPLICATION_CREATE", "Loan", "-", undefined, errors.join(" "));
  const product = getProduct(ctx.db, input.productId);
  const s = ctx.db.config.settings;
  const year = today(ctx.db).slice(0, 4);
  const loan: Loan = {
    id: newId(ctx.db, "ln"),
    ref: `${s.loanRefPrefix}${year}-${String(nextSeq(ctx.db, `loanRef:${year}`)).padStart(5, "0")}`,
    borrowerId: input.borrowerId,
    productId: product.id,
    productCode: product.code,
    productName: product.name,
    terms: {
      currency: product.currency,
      frequency: product.frequency,
      interestMethod: product.interestMethod,
      annualRate: input.annualRate ?? product.annualRate,
      gracePeriodDays: product.gracePeriodDays,
      fees: structuredClone(product.fees),
      penalty: { ...product.penalty },
      waterfall: [...product.waterfall],
    },
    requestedAmount: input.amount,
    tenure: input.tenure,
    purpose: input.purpose,
    status: "DRAFT",
    collateral: [],
    documents: [],
    schedules: [],
    repayments: [],
    collections: [],
    promises: [],
    createdAt: ctx.now,
    createdBy: ctx.actor.name,
    createdById: ctx.actor.id,
    accountOfficerId: input.accountOfficerId ?? getBorrower(ctx.db, input.borrowerId).accountOfficerId,
  };
  ctx.db.loans.unshift(loan);
  audit(ctx, { action: "APPLICATION_CREATED", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Created application ${loan.ref} for ${formatMoney(ctx.db.config, input.amount)} over ${input.tenure} installments` });
  if (submit) {
    const r = submitApplication(ctx, loan.id);
    return { ...r, id: loan.id };
  }
  return { message: `Application ${loan.ref} saved as draft.`, id: loan.id };
}

function setPreview(ctx: Ctx, loan: Loan, amount: Minor, tenure: number, reason: string) {
  const installments = buildSchedule(ctx.db.config, { principal: amount, tenure, startDate: today(ctx.db), terms: loan.terms });
  loan.schedules = [{ version: 0, createdAt: ctx.now, reason, startDate: today(ctx.db), principal: amount, annualRate: loan.terms.annualRate, tenure, installments }];
}

export function submitApplication(ctx: Ctx, loanId: string): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "applications.create", "APPLICATION_SUBMIT", "Loan", loan.id, loan.ref);
  if (loan.status !== "DRAFT" && loan.status !== "RETURNED") throw new DomainError(`Only draft or returned applications can be submitted (current: ${loan.status}).`);
  const errors = validateApplication(ctx.db, { borrowerId: loan.borrowerId, productId: loan.productId, amount: loan.requestedAmount, tenure: loan.tenure, purpose: loan.purpose });
  if (errors.length) block(ctx, "APPLICATION_SUBMIT", "Loan", loan.id, loan.ref, errors.join(" "));
  const before = loan.status;
  loan.status = "SUBMITTED";
  loan.submittedAt = ctx.now;
  setPreview(ctx, loan, loan.requestedAmount, loan.tenure, "Application preview");
  audit(ctx, { action: "APPLICATION_SUBMITTED", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Application submitted; ${loan.tenure}-installment schedule preview generated`, changes: [{ field: "status", before, after: "SUBMITTED" }] });
  const product = getProduct(ctx.db, loan.productId);
  if (product.eligibility.automatedOnSubmit) {
    const ev = runEligibility(ctx, loan.id, "AUTOMATED");
    return { message: `Application ${loan.ref} submitted. Automated eligibility: ${ev.overall}.` };
  }
  return { message: `Application ${loan.ref} submitted.` };
}

function activeBureauProfile(config: Config): BureauProfile | undefined {
  return config.bureauProfiles.find((p) => p.active);
}

/** Deterministic mock bureau response for the demo connector (seeded from the borrower's primary ID). */
function mockBureauResponse(config: Config, profile: BureauProfile, borrower: Borrower) {
  let h = 0;
  for (const ch of borrower.primaryId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const overrides = profile.mockResponses.find((m) => m.primaryId === borrower.primaryId);
  const score = overrides?.score ?? 560 + (h % 260);
  const defaults = overrides?.defaults ?? (score < 600 ? 1 + (h % 2) : 0);
  const incomeFactor = (h % 30) / 100;
  const externalMonthlyObligation = Math.round(borrower.monthlyIncome * incomeFactor);
  return {
    score,
    defaults,
    delinquencies: defaults + (score < 650 ? 1 : 0),
    accounts: 1 + (h % 6),
    externalMonthlyObligation,
    externalDebt: externalMonthlyObligation * 12,
    ref: `${config.settings.loanRefPrefix}CB-${(h % 1_000_000).toString().padStart(6, "0")}`,
  };
}

/**
 * Credit Bureau Check connector (PRD 4.2.1). Reuses an unexpired successful report inside the configured
 * validity window unless a fresh pull is forced; records the inquiry and audits it.
 */
export function bureauCheck(ctx: Ctx, borrowerId: string, opts: { trigger: "AUTOMATED" | "MANUAL"; loanId?: string; forceFresh?: boolean }): { report: BureauReport; reused: boolean } {
  const borrower = getBorrower(ctx.db, borrowerId);
  if (opts.trigger === "MANUAL") guard(ctx, "bureau.check", "BUREAU_CHECK", "Borrower", borrower.id, borrower.ref);
  const profile = activeBureauProfile(ctx.db.config);
  if (!profile) throw new DomainError("No active credit bureau connector profile is configured.");
  if (!opts.forceFresh) {
    const valid = ctx.db.bureauReports
      .filter((r) => r.borrowerId === borrowerId && r.status === "SUCCESS")
      .sort((a, b) => b.inquiredAt.localeCompare(a.inquiredAt))
      .find((r) => daysBetween(r.inquiredAt.slice(0, 10), today(ctx.db)) <= profile.validityDays);
    if (valid) return { report: valid, reused: true };
  }
  const base: BureauReport = {
    id: newId(ctx.db, "cbr"),
    borrowerId,
    loanId: opts.loanId,
    profileId: profile.id,
    bureauName: profile.name,
    trigger: opts.trigger,
    initiatedBy: ctx.actor.name,
    inquiredAt: ctx.now,
    status: "SUCCESS",
  };
  let report: BureauReport;
  if (profile.simulateOutage) {
    report = { ...base, status: "UNAVAILABLE" };
  } else {
    const r = mockBureauResponse(ctx.db.config, profile, borrower);
    report = {
      ...base,
      bureauRef: r.ref,
      score: r.score,
      defaults: r.defaults,
      delinquencies: r.delinquencies,
      accounts: r.accounts,
      externalDebt: r.externalDebt,
      externalMonthlyObligation: r.externalMonthlyObligation,
    };
  }
  ctx.db.bureauReports.unshift(report);
  audit(ctx, {
    action: report.status === "SUCCESS" ? "BUREAU_INQUIRY" : "BUREAU_INQUIRY_UNAVAILABLE",
    entityType: "Borrower",
    entityId: borrower.id,
    entityLabel: borrower.ref,
    summary:
      report.status === "SUCCESS"
        ? `${opts.trigger === "MANUAL" ? "Manual" : "Automated"} credit bureau check via ${profile.name}: score ${report.score}, ${report.defaults} default(s), ref ${report.bureauRef}`
        : `${opts.trigger === "MANUAL" ? "Manual" : "Automated"} credit bureau check via ${profile.name}: Unavailable / Pending Retry`,
  });
  return { report, reused: false };
}

function monthlyEquivalent(db: Db, loan: Pick<Loan, "terms">, installment: Minor): Minor {
  const f = frequencyMeta(db.config, loan.terms.frequency);
  return Math.round((installment * f.periodsPerYear) / 12);
}

export function runEligibility(ctx: Ctx, loanId: string, trigger: "AUTOMATED" | "MANUAL", opts: { forceFreshBureau?: boolean } = {}): EligibilityEvaluation {
  const loan = getLoan(ctx.db, loanId);
  if (trigger === "MANUAL") guard(ctx, "applications.review", "ELIGIBILITY_RUN", "Loan", loan.id, loan.ref);
  const product = getProduct(ctx.db, loan.productId);
  const borrower = getBorrower(ctx.db, loan.borrowerId);
  const rules = product.eligibility;
  let bureau: BureauReport | undefined;
  if (rules.bureauCheckRequired || rules.minBureauScore !== null) {
    const { report } = bureauCheck(ctx, borrower.id, { trigger, loanId: loan.id, forceFresh: opts.forceFreshBureau });
    bureau = report;
    loan.bureauReportId = report.id;
  }
  const amount = loan.approvedAmount ?? loan.requestedAmount;
  const preview = buildSchedule(ctx.db.config, { principal: amount, tenure: loan.tenure, startDate: today(ctx.db), terms: loan.terms });
  const others = ctx.db.loans.filter((l) => l.borrowerId === borrower.id && l.id !== loan.id && isServicing(l));
  const internalOverdue = others.reduce((a, l) => a + (positionOf(ctx.db, l)?.overdueAmount ?? 0), 0);
  const borrowerType = ctx.db.config.lookups.borrowerTypes.find((t) => t.code === borrower.type);
  const { results, overall } = evaluateEligibility({
    rules,
    borrower,
    ageApplies: String(borrowerType?.meta?.ageApplies ?? "false") === "true",
    amount,
    newMonthlyInstallment: monthlyEquivalent(ctx.db, loan, (preview[0]?.principal ?? 0) + (preview[0]?.interest ?? 0) + (preview[0]?.fee ?? 0)),
    activeLoanCount: others.length,
    internalOverdue,
    bureau,
    collateral: loan.collateral,
    asOf: today(ctx.db),
    format: (m) => formatMoney(ctx.db.config, m),
  });
  const ev: EligibilityEvaluation = { trigger, ranAt: ctx.now, ranBy: ctx.actor.name, bureauReportId: bureau?.id, results, overall };
  if (trigger === "AUTOMATED") loan.automatedEligibility = ev;
  else loan.manualEligibility = ev;
  audit(ctx, {
    action: trigger === "AUTOMATED" ? "ELIGIBILITY_AUTOMATED" : "ELIGIBILITY_MANUAL",
    entityType: "Loan",
    entityId: loan.id,
    entityLabel: loan.ref,
    summary: `${trigger === "AUTOMATED" ? "Automated" : "Manual"} eligibility evaluation: ${overall} (${results.filter((r) => r.outcome === "FAILED").length} failed, ${results.filter((r) => r.outcome === "FLAGGED").length} flagged)`,
  });
  return ev;
}

export function startReview(ctx: Ctx, loanId: string): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "applications.review", "APPLICATION_REVIEW", "Loan", loan.id, loan.ref);
  if (loan.status !== "SUBMITTED") throw new DomainError("Only submitted applications can move to review.");
  loan.status = "UNDER_REVIEW";
  audit(ctx, { action: "APPLICATION_UNDER_REVIEW", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: "Application moved to Under Review", changes: [{ field: "status", before: "SUBMITTED", after: "UNDER_REVIEW" }] });
  return { message: `${loan.ref} is now under review.` };
}

export function signOffEligibility(ctx: Ctx, loanId: string, outcome: RuleOutcome, notes: string): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "applications.eligibility.override", "ELIGIBILITY_SIGN_OFF", "Loan", loan.id, loan.ref);
  const text = requireReason(ctx, notes, "sign-off justification");
  const system = (loan.manualEligibility ?? loan.automatedEligibility)?.overall;
  const override = !!system && system !== outcome;
  loan.signOff = { by: ctx.actor.name, at: ctx.now, outcome, override, notes: text };
  audit(ctx, {
    action: override ? "ELIGIBILITY_OVERRIDE" : "ELIGIBILITY_SIGN_OFF",
    entityType: "Loan",
    entityId: loan.id,
    entityLabel: loan.ref,
    summary: override ? `Manual eligibility override: ${system} → ${outcome}` : `Manual eligibility signed off as ${outcome}`,
    reason: text,
  });
  return { message: "Eligibility sign-off recorded." };
}

export function addCollateral(ctx: Ctx, loanId: string, c: Omit<Collateral, "id">): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "applications.collateral.manage", "COLLATERAL_ADD", "Loan", loan.id, loan.ref);
  if (c.valuation <= 0) throw new DomainError("Collateral valuation must be greater than zero.");
  loan.collateral.push({ ...c, id: newId(ctx.db, "col") });
  audit(ctx, { action: "COLLATERAL_ADDED", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Recorded ${lookupLabel(ctx.db.config, "collateralTypes", c.typeCode)} valued ${formatMoney(ctx.db.config, c.valuation)} (${c.verification})` });
  return { message: "Collateral recorded." };
}

export function setCollateralVerification(ctx: Ctx, loanId: string, collateralId: string, verification: Collateral["verification"]): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "applications.collateral.manage", "COLLATERAL_VERIFY", "Loan", loan.id, loan.ref);
  const c = loan.collateral.find((x) => x.id === collateralId);
  if (!c) throw new DomainError("Collateral not found.");
  const before = c.verification;
  c.verification = verification;
  audit(ctx, { action: "COLLATERAL_VERIFICATION", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Collateral ${c.description} marked ${verification}`, changes: [{ field: "verification", before, after: verification }] });
  return { message: `Collateral marked ${verification.toLowerCase()}.` };
}

export type DecisionInput = { outcome: "APPROVED" | "RECOMMENDED" | "REJECTED" | "RETURNED"; amount?: Minor; tenure?: number; reason?: string; notes?: string; conditions?: string };

function approvalLimitCheck(ctx: Ctx, loan: Loan, amount: Minor) {
  const role = roleOf(ctx.db, ctx.actor);
  if (!role || role.approvalLimit === null || amount > role.approvalLimit) {
    block(
      ctx,
      "APPLICATION_APPROVED",
      "Loan",
      loan.id,
      loan.ref,
      `Approval of ${formatMoney(ctx.db.config, amount)} exceeds your configured approval limit of ${role?.approvalLimit == null ? "none" : formatMoney(ctx.db.config, role.approvalLimit)}.`,
    );
  }
}

/**
 * Underwriting decision (PRD 4.3). With the LOAN_APPROVAL workflow enabled, the decision is recorded on the
 * current workflow step (approve / recommend / return / reject); the loan is approved when the last applicable
 * step completes. Approvers are always bound by their role's approval limit when they approve.
 */
export function decideApplication(ctx: Ctx, loanId: string, input: DecisionInput): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  const perm = input.outcome === "RETURNED" ? "applications.review" : "applications.approve";
  guard(ctx, perm, `APPLICATION_${input.outcome}`, "Loan", loan.id, loan.ref);
  if (loan.status !== "UNDER_REVIEW") throw new DomainError("Decisions can only be made on applications Under Review.");
  const product = getProduct(ctx.db, loan.productId);
  const amount = input.amount ?? loan.approvedAmount ?? loan.requestedAmount;
  const tenure = input.tenure ?? loan.tenure;
  if (input.outcome === "APPROVED" || input.outcome === "RECOMMENDED") {
    if (amount > product.principalMax || amount < product.principalMin) throw new DomainError("Approved principal must be within the product limits.");
    if (tenure > product.tenureMax || tenure < product.tenureMin) throw new DomainError("Approved tenure must be within the product limits.");
  }
  const reason = input.outcome === "REJECTED" || input.outcome === "RETURNED" ? requireReason(ctx, input.reason, input.outcome === "REJECTED" ? "rejection" : "return") : undefined;

  if (!workflowEnabled(ctx.db, "LOAN_APPROVAL")) {
    if (input.outcome === "RECOMMENDED") throw new DomainError("Recommendations require the loan approval workflow to be enabled.");
    if (input.outcome === "APPROVED") {
      approvalLimitCheck(ctx, loan, amount);
      return applyLoanApproval(ctx, loan, { amount, tenure, notes: input.notes, conditions: input.conditions });
    }
    return applyLoanRejection(ctx, loan, input.outcome, reason!, input.notes);
  }

  let req = ctx.db.requests.find((r) => r.status === "PENDING" && r.action === "LOAN_APPROVAL" && r.entityId === loan.id);
  if (!req) {
    req =
      queueRequest(
        ctx,
        {
          action: "LOAN_APPROVAL",
          entityType: "Loan",
          entityId: loan.id,
          entityLabel: loan.ref,
          summary: `Approve ${formatMoney(ctx.db.config, amount)} over ${tenure} installments for ${loan.ref}`,
          payload: { amount, tenure, notes: input.notes ?? "", conditions: input.conditions ?? "" },
          context: { amount: major(ctx.db, amount), tenure },
        },
        { id: loan.createdById ?? `applicant:${loan.id}`, name: loan.createdBy },
      ) ?? undefined;
    if (!req) {
      // No applicable step (e.g. every condition false): the decider's own authority applies.
      if (input.outcome === "APPROVED" || input.outcome === "RECOMMENDED") {
        approvalLimitCheck(ctx, loan, amount);
        return applyLoanApproval(ctx, loan, { amount, tenure, notes: input.notes, conditions: input.conditions });
      }
      return applyLoanRejection(ctx, loan, input.outcome, reason!, input.notes);
    }
  }
  if (input.outcome === "APPROVED" || input.outcome === "RECOMMENDED") {
    req.payload = { ...req.payload, amount, tenure, notes: input.notes ?? req.payload.notes, conditions: input.conditions ?? req.payload.conditions };
  }
  const kind = ({ APPROVED: "approved", RECOMMENDED: "recommended", REJECTED: "rejected", RETURNED: "returned" } as const)[input.outcome];
  if (kind === "approved") approvalLimitCheck(ctx, loan, amount);
  return decideStep(ctx, req, kind, reason ?? input.notes);
}

function applyLoanApproval(ctx: Ctx, loan: Loan, terms: { amount: Minor; tenure: number; notes?: string; conditions?: string }): CommandResult {
  const before = loan.status;
  loan.status = "APPROVED";
  loan.approvedAmount = terms.amount;
  loan.tenure = terms.tenure;
  loan.decision = { by: ctx.actor.name, at: ctx.now, outcome: "APPROVED", notes: terms.notes, conditions: terms.conditions };
  setPreview(ctx, loan, terms.amount, terms.tenure, "Approved terms");
  audit(ctx, {
    action: "APPLICATION_APPROVED",
    entityType: "Loan",
    entityId: loan.id,
    entityLabel: loan.ref,
    summary: `Approved ${formatMoney(ctx.db.config, terms.amount)} over ${terms.tenure} installments${terms.amount !== loan.requestedAmount ? ` (requested ${formatMoney(ctx.db.config, loan.requestedAmount)})` : ""}`,
    changes: [
      { field: "status", before, after: "APPROVED" },
      { field: "approvedAmount", after: formatMoney(ctx.db.config, terms.amount) },
    ],
  });
  return { message: `${loan.ref} approved for ${formatMoney(ctx.db.config, terms.amount)}.` };
}

function applyLoanRejection(ctx: Ctx, loan: Loan, outcome: "REJECTED" | "RETURNED", reason: string, notes?: string): CommandResult {
  const before = loan.status;
  loan.status = outcome;
  loan.decision = { by: ctx.actor.name, at: ctx.now, outcome, reason, notes };
  audit(ctx, {
    action: `APPLICATION_${outcome}`,
    entityType: "Loan",
    entityId: loan.id,
    entityLabel: loan.ref,
    summary: outcome === "REJECTED" ? "Application rejected" : "Application returned for modification",
    reason,
    changes: [{ field: "status", before, after: outcome }],
  });
  return { message: outcome === "REJECTED" ? `${loan.ref} rejected.` : `${loan.ref} returned for modification.` };
}

requestAppliers.LOAN_APPROVAL = (ctx, req) => {
  const p = req.payload as { amount: Minor; tenure: number; notes?: string; conditions?: string };
  return applyLoanApproval(ctx, getLoan(ctx.db, req.entityId), p);
};
requestRejecters.LOAN_APPROVAL = (ctx, req, outcome, reason) => {
  applyLoanRejection(ctx, getLoan(ctx.db, req.entityId), outcome, reason ?? "");
};

// ---------------------------------------------------------------------------
// Disbursement (Module 5)
// ---------------------------------------------------------------------------

export type DisbursementInput = { date: IsoDate; channel: string; accountRef: string; reference: string };

export function disbursementReadiness(db: Db, loan: Loan): { label: string; ok: boolean; detail: string }[] {
  const borrower = db.borrowers.find((b) => b.id === loan.borrowerId);
  const product = db.products.find((p) => p.id === loan.productId);
  const ev = loan.manualEligibility ?? loan.automatedEligibility;
  const amount = loan.approvedAmount ?? loan.requestedAmount;
  const collateralNeeded = product?.eligibility.collateralRequiredAbove != null && amount > product.eligibility.collateralRequiredAbove;
  const collateralOk = !collateralNeeded || loan.collateral.some((c) => c.verification === "VERIFIED");
  const eligibilityOk = loan.signOff ? loan.signOff.outcome !== "FAILED" : ev?.overall === "PASSED";
  return [
    { label: "Loan approved", ok: loan.status === "APPROVED", detail: `Status ${loan.status}` },
    { label: "Borrower KYC verified", ok: borrower?.kycStatus === "VERIFIED", detail: `KYC ${borrower?.kycStatus ?? "unknown"}` },
    {
      label: "Eligibility satisfied",
      ok: eligibilityOk,
      detail: loan.signOff ? `Signed off ${loan.signOff.outcome} by ${loan.signOff.by}` : ev ? `System result ${ev.overall}` : "Not evaluated",
    },
    { label: "Collateral requirement", ok: collateralOk, detail: collateralNeeded ? (collateralOk ? "Verified collateral on file" : "Verified collateral required") : "Not required" },
  ];
}

export function disburse(ctx: Ctx, loanId: string, input: DisbursementInput): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "disbursements.execute", "DISBURSEMENT", "Loan", loan.id, loan.ref);
  if (loan.status !== "APPROVED") block(ctx, "DISBURSEMENT", "Loan", loan.id, loan.ref, `Only "Approved" loans can be disbursed (current status: ${loan.status}).`);
  const failing = disbursementReadiness(ctx.db, loan).filter((c) => !c.ok);
  if (failing.length) block(ctx, "DISBURSEMENT", "Loan", loan.id, loan.ref, `Disbursement checks not satisfied: ${failing.map((f) => f.label).join(", ")}.`);
  if (!input.reference.trim()) throw new DomainError("Disbursement transaction reference is required.");
  if (workflowEnabled(ctx.db, "DISBURSEMENT") && queueRequest(ctx, { action: "DISBURSEMENT", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Disburse ${formatMoney(ctx.db.config, loan.approvedAmount ?? 0)} for ${loan.ref}`, payload: { ...input }, context: { amount: major(ctx.db, loan.approvedAmount ?? 0) } })) {
    return { message: "Disbursement submitted for approval.", pending: true };
  }
  return applyDisbursement(ctx, loan, input);
}

function applyDisbursement(ctx: Ctx, loan: Loan, input: DisbursementInput): CommandResult {
  const gross = loan.approvedAmount ?? loan.requestedAmount;
  const fees = upfrontFees(ctx.db.config, gross, loan.terms.fees);
  const product = getProduct(ctx.db, loan.productId);
  const deposit = product.securityDepositPercent ? percentOf(gross, product.securityDepositPercent, ctx.db.config.settings.roundingMode) : 0;
  const depositDeducted = deposit > 0 && ruleText(ctx.db.config, "loans.securityDeposit.collection") === "DEDUCT_FROM_DISBURSEMENT";
  const installments = buildSchedule(ctx.db.config, { principal: gross, tenure: loan.tenure, startDate: input.date, terms: loan.terms });
  loan.schedules = [...loan.schedules.filter((s) => s.version > 0), { version: 1, createdAt: ctx.now, reason: "Disbursement", startDate: input.date, principal: gross, annualRate: loan.terms.annualRate, tenure: loan.tenure, installments }];
  loan.disbursement = { ...input, gross, fees, net: gross - fees - (depositDeducted ? deposit : 0), by: ctx.actor.name, at: ctx.now };
  if (deposit > 0) loan.securityDeposit = { amount: deposit, status: "HELD", heldSince: input.date };
  loan.status = "ACTIVE";
  audit(ctx, {
    action: "LOAN_DISBURSED",
    entityType: "Loan",
    entityId: loan.id,
    entityLabel: loan.ref,
    summary: `Disbursed gross ${formatMoney(ctx.db.config, gross)}, fees ${formatMoney(ctx.db.config, fees)}${deposit ? `, security deposit ${formatMoney(ctx.db.config, deposit)}` : ""}, net ${formatMoney(ctx.db.config, loan.disbursement.net)} on ${input.date} (ref ${input.reference})`,
    changes: [{ field: "status", before: "APPROVED", after: "ACTIVE" }],
  });
  refreshLoan(ctx, loan);
  return { message: `${loan.ref} disbursed. Net ${formatMoney(ctx.db.config, loan.disbursement.net)} released.` };
}

export function cancelLoan(ctx: Ctx, loanId: string, reason: string): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "loans.cancel", "LOAN_CANCEL", "Loan", loan.id, loan.ref);
  if (loan.disbursement || !["APPROVED", "SUBMITTED", "UNDER_REVIEW", "RETURNED", "DRAFT"].includes(loan.status)) {
    block(ctx, "LOAN_CANCEL", "Loan", loan.id, loan.ref, "Only loans that have not been disbursed can be cancelled.");
  }
  const text = requireReason(ctx, reason, "cancellation");
  const before = loan.status;
  loan.status = "CANCELLED";
  loan.cancellation = { by: ctx.actor.name, at: ctx.now, reason: text };
  audit(ctx, { action: "LOAN_CANCELLED", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: "Loan cancelled before disbursement", reason: text, changes: [{ field: "status", before, after: "CANCELLED" }] });
  return { message: `${loan.ref} cancelled.` };
}

// ---------------------------------------------------------------------------
// Repayments (Module 6)
// ---------------------------------------------------------------------------

export type RepaymentInput = { date: IsoDate; amount: Minor; method: string; reference: string; kind?: "REGULAR" | "PAYOFF" };

export function postRepayment(ctx: Ctx, loanId: string, input: RepaymentInput): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  const kind = input.kind ?? "REGULAR";
  guard(ctx, kind === "PAYOFF" ? "repayments.payoff" : "repayments.post", "REPAYMENT_POST", "Loan", loan.id, loan.ref);
  if (!isServicing(loan)) block(ctx, "REPAYMENT_POST", "Loan", loan.id, loan.ref, `Repayments can only be posted to active loans (current status: ${loan.status}).`);
  const reference = input.reference.trim();
  if (!reference) throw new DomainError("Payment reference is required.");
  if (loan.repayments.some((r) => r.reference.toLowerCase() === reference.toLowerCase())) {
    block(ctx, "REPAYMENT_POST", "Loan", loan.id, loan.ref, `Payment reference "${reference}" has already been posted to this loan.`);
  }
  if (input.amount <= 0) throw new DomainError("Payment amount must be greater than zero.");
  if (loan.disbursement && input.date < loan.disbursement.date) throw new DomainError("Payment date cannot be before the disbursement date.");
  const schedule = activeSchedule(loan)!;
  if (kind === "PAYOFF") {
    const pos = positionOf(ctx.db, loan, input.date)!;
    const quote = payoffQuote(schedule, pos.installments, input.date, ctx.db.config.settings.roundingMode);
    if (input.amount < quote.total) throw new DomainError(`Payoff amount must be at least the settlement quote of ${formatMoney(ctx.db.config, quote.total)}.`);
  }
  const r: Repayment = {
    id: newId(ctx.db, "pay"),
    reference,
    date: input.date,
    amount: input.amount,
    method: input.method,
    kind,
    scheduleVersion: schedule.version,
    status: "POSTED",
    allocation: { penalty: 0, fee: 0, interest: 0, principal: 0, advance: 0 },
    postedBy: ctx.actor.name,
    postedAt: ctx.now,
  };
  loan.repayments.push(r);
  refreshLoan(ctx, loan);
  const a = r.allocation;
  audit(ctx, {
    action: kind === "PAYOFF" ? "PAYOFF_POSTED" : "REPAYMENT_POSTED",
    entityType: "Loan",
    entityId: loan.id,
    entityLabel: loan.ref,
    summary: `${kind === "PAYOFF" ? "Payoff" : "Repayment"} ${formatMoney(ctx.db.config, r.amount)} (${reference}) allocated — penalty ${formatMoney(ctx.db.config, a.penalty)}, fee ${formatMoney(ctx.db.config, a.fee)}, interest ${formatMoney(ctx.db.config, a.interest)}, principal ${formatMoney(ctx.db.config, a.principal)}${a.advance ? `, advance ${formatMoney(ctx.db.config, a.advance)}` : ""}`,
  });
  updatePromises(ctx, loan);
  return { message: `Payment ${reference} posted.`, id: r.id };
}

export function reverseRepayment(ctx: Ctx, loanId: string, repaymentId: string, reason: string): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "repayments.reverse", "REPAYMENT_REVERSAL", "Loan", loan.id, loan.ref);
  const r = loan.repayments.find((x) => x.id === repaymentId);
  if (!r) throw new DomainError("Repayment not found.");
  if (r.status === "REVERSED") throw new DomainError("This payment is already reversed.");
  if (r.scheduleVersion !== activeSchedule(loan)?.version) throw new DomainError("Payments posted before a restructure cannot be reversed.");
  const text = requireReason(ctx, reason, "reversal");
  if (workflowEnabled(ctx.db, "REPAYMENT_REVERSAL") && queueRequest(ctx, { action: "REPAYMENT_REVERSAL", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Reverse payment ${r.reference} (${formatMoney(ctx.db.config, r.amount)})`, payload: { repaymentId, reason: text }, context: { amount: major(ctx.db, r.amount) } })) {
    return { message: "Reversal submitted for approval.", pending: true };
  }
  return applyReversal(ctx, loan, repaymentId, text);
}

function applyReversal(ctx: Ctx, loan: Loan, repaymentId: string, reason: string): CommandResult {
  const r = loan.repayments.find((x) => x.id === repaymentId)!;
  r.status = "REVERSED";
  r.reversal = { by: ctx.actor.name, at: ctx.now, reason };
  if (loan.status === "CLOSED") loan.status = "ACTIVE";
  refreshLoan(ctx, loan);
  audit(ctx, { action: "REPAYMENT_REVERSED", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Payment ${r.reference} (${formatMoney(ctx.db.config, r.amount)}) reversed; balances restored`, reason });
  return { message: `Payment ${r.reference} reversed.` };
}

// ---------------------------------------------------------------------------
// Delinquency, collections & restructuring (Module 7)
// ---------------------------------------------------------------------------

/** Evaluates DPD for every servicing loan, assesses contracted late penalties once per overdue installment and updates statuses. */
export function evaluateDelinquency(ctx: Ctx, opts: { system?: boolean } = {}): CommandResult {
  if (!opts.system) guard(ctx, "collections.delinquency.run", "DELINQUENCY_RUN");
  const asOf = today(ctx.db);
  let penalties = 0;
  let delinquent = 0;
  for (const loan of ctx.db.loans.filter(isServicing)) {
    const pos = positionOf(ctx.db, loan);
    const schedule = activeSchedule(loan);
    if (!pos || !schedule) continue;
    for (const st of pos.installments) {
      if (st.dpd <= 0) continue;
      const plan = schedule.installments.find((i) => i.no === st.no)!;
      if (plan.penaltyAssessedOn) continue;
      const amount = penaltyFor(loan.terms.penalty, st.outstanding, ctx.db.config.settings.roundingMode);
      if (amount <= 0) continue;
      plan.penalty = amount;
      plan.penaltyAssessedOn = asOf;
      penalties += 1;
      audit(ctx, { action: "PENALTY_ASSESSED", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Late penalty ${formatMoney(ctx.db.config, amount)} assessed on installment #${st.no} (${st.dpd} DPD)` });
    }
    refreshLoan(ctx, loan);
    if (loan.status === "DELINQUENT") delinquent += 1;
    updatePromises(ctx, loan);
  }
  audit(ctx, { action: "DELINQUENCY_EVALUATED", entityType: "Portfolio", entityId: "-", summary: `Delinquency evaluated as of ${asOf}: ${delinquent} delinquent loan(s), ${penalties} penalty assessment(s)` });
  return { message: `Evaluated as of ${asOf}: ${delinquent} delinquent loan(s), ${penalties} new penalty assessment(s).` };
}

function updatePromises(ctx: Ctx, loan: Loan) {
  const pos = positionOf(ctx.db, loan);
  for (const p of loan.promises.filter((x) => x.status === "OPEN")) {
    const paidSince = loan.repayments.filter((r) => r.status === "POSTED" && r.postedAt >= p.createdAt && r.date <= p.promiseDate).reduce((a, r) => a + r.amount, 0);
    if (paidSince >= p.amount || (pos && pos.overdueAmount === 0 && paidSince > 0)) p.status = "KEPT";
    else if (today(ctx.db) > p.promiseDate) p.status = "BROKEN";
  }
}

export function logCollectionActivity(ctx: Ctx, loanId: string, input: { channel: string; notes: string; nextFollowUp?: IsoDate }): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "collections.manage", "COLLECTION_LOG", "Loan", loan.id, loan.ref);
  if (!input.notes.trim()) throw new DomainError("Notes are required.");
  loan.collections.unshift({ id: newId(ctx.db, "col"), ...input, at: ctx.now, by: ctx.actor.name });
  audit(ctx, { action: "COLLECTION_ACTIVITY", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `${lookupLabel(ctx.db.config, "collectionChannels", input.channel)}: ${input.notes}` });
  return { message: "Collection activity logged." };
}

export function recordPromise(ctx: Ctx, loanId: string, input: { amount: Minor; promiseDate: IsoDate }): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "collections.manage", "PTP_CREATE", "Loan", loan.id, loan.ref);
  if (input.amount <= 0) throw new DomainError("Promised amount must be greater than zero.");
  if (input.promiseDate < today(ctx.db)) throw new DomainError("Promise date cannot be in the past.");
  loan.promises.unshift({ id: newId(ctx.db, "ptp"), ...input, status: "OPEN", createdAt: ctx.now, createdBy: ctx.actor.name });
  audit(ctx, { action: "PTP_RECORDED", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Promise-to-Pay ${formatMoney(ctx.db.config, input.amount)} due ${input.promiseDate} recorded (Open)` });
  return { message: "Promise-to-Pay recorded." };
}

export function requestPenaltyWaiver(ctx: Ctx, loanId: string, amount: Minor, reason: string): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "waivers.request", "PENALTY_WAIVER", "Loan", loan.id, loan.ref);
  const pos = positionOf(ctx.db, loan);
  if (!pos || pos.penaltyOutstanding <= 0) throw new DomainError("This loan has no outstanding penalty.");
  if (amount <= 0 || amount > pos.penaltyOutstanding) throw new DomainError(`Waiver must be between 0 and the outstanding penalty of ${formatMoney(ctx.db.config, pos.penaltyOutstanding)}.`);
  const text = requireReason(ctx, reason, "waiver");
  if (workflowEnabled(ctx.db, "PENALTY_WAIVER") && queueRequest(ctx, { action: "PENALTY_WAIVER", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Waive ${formatMoney(ctx.db.config, amount)} in late penalties on ${loan.ref}`, payload: { amount, reason: text }, context: { amount: major(ctx.db, amount) } })) {
    return { message: "Waiver request status: Pending Checker Approval. Penalty balance unchanged until the approval workflow completes.", pending: true };
  }
  return applyWaiver(ctx, loan, amount, text);
}

function applyWaiver(ctx: Ctx, loan: Loan, amount: Minor, reason: string): CommandResult {
  const schedule = activeSchedule(loan)!;
  const pos = positionOf(ctx.db, loan)!;
  let left = amount;
  for (const st of pos.installments) {
    if (left <= 0) break;
    const plan = schedule.installments.find((i) => i.no === st.no)!;
    const open = Math.max(0, plan.penalty - plan.penaltyWaived - st.penaltyPaid);
    const take = Math.min(open, left);
    plan.penaltyWaived += take;
    left -= take;
  }
  refreshLoan(ctx, loan);
  audit(ctx, { action: "PENALTY_WAIVED", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Waived ${formatMoney(ctx.db.config, amount)} in late penalties`, reason });
  return { message: `Penalty waiver of ${formatMoney(ctx.db.config, amount)} applied.` };
}

export type RestructureInput = { tenure: number; annualRate: number; capitalizeArrears: boolean; reason: string };

export function restructureLoan(ctx: Ctx, loanId: string, input: RestructureInput): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "loans.restructure", "RESTRUCTURE", "Loan", loan.id, loan.ref);
  if (loan.status !== "ACTIVE" && loan.status !== "DELINQUENT" && loan.status !== "RESTRUCTURED") block(ctx, "RESTRUCTURE", "Loan", loan.id, loan.ref, "Only active or delinquent loans can be restructured.");
  if (input.tenure <= 0) throw new DomainError("New tenure must be at least one installment.");
  const text = requireReason(ctx, input.reason, "restructuring");
  if (workflowEnabled(ctx.db, "RESTRUCTURE") && queueRequest(ctx, { action: "RESTRUCTURE", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Restructure ${loan.ref} to ${input.tenure} installments at ${input.annualRate}% p.a.`, payload: { ...input, reason: text }, context: { amount: major(ctx.db, positionOf(ctx.db, loan)?.principalOutstanding ?? 0), tenure: input.tenure } })) {
    return { message: "Restructuring submitted for approval.", pending: true };
  }
  return applyRestructure(ctx, loan, { ...input, reason: text });
}

function applyRestructure(ctx: Ctx, loan: Loan, input: RestructureInput): CommandResult {
  const pos = positionOf(ctx.db, loan)!;
  const prior = activeSchedule(loan)!;
  const principal = pos.principalOutstanding + (input.capitalizeArrears ? pos.interestOutstanding + pos.feeOutstanding + pos.penaltyOutstanding : 0);
  const startDate = today(ctx.db);
  const terms = { ...loan.terms, annualRate: input.annualRate };
  const installments = buildSchedule(ctx.db.config, { principal, tenure: input.tenure, startDate, terms: { ...terms, fees: [] } });
  const version = prior.version + 1;
  loan.schedules.push({ version, createdAt: ctx.now, reason: `Restructure: ${input.reason}`, startDate, principal, annualRate: input.annualRate, tenure: input.tenure, installments });
  const before = loan.status;
  loan.terms = terms;
  loan.status = "RESTRUCTURED";
  audit(ctx, {
    action: "LOAN_RESTRUCTURED",
    entityType: "Loan",
    entityId: loan.id,
    entityLabel: loan.ref,
    summary: `Restructured: new schedule v${version} of ${input.tenure} installments for ${formatMoney(ctx.db.config, principal)} at ${input.annualRate}% p.a.; schedule v${prior.version} preserved`,
    reason: input.reason,
    changes: [
      { field: "status", before, after: "RESTRUCTURED" },
      { field: "annualRate", before: String(prior.annualRate), after: String(input.annualRate) },
    ],
  });
  return { message: `${loan.ref} restructured into ${input.tenure} installments.` };
}

export function writeOffLoan(ctx: Ctx, loanId: string, reasonCode: string, notes: string): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "loans.writeoff", "WRITE_OFF", "Loan", loan.id, loan.ref);
  if (!isServicing(loan)) block(ctx, "WRITE_OFF", "Loan", loan.id, loan.ref, "Only active or delinquent loans can be written off.");
  if (!reasonCode) throw new DomainError("Select a configured write-off reason.");
  const reason = `${lookupLabel(ctx.db.config, "writeOffReasons", reasonCode)}${notes.trim() ? ` — ${notes.trim()}` : ""}`;
  if (workflowEnabled(ctx.db, "WRITE_OFF") && queueRequest(ctx, { action: "WRITE_OFF", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Write off ${loan.ref}`, payload: { reason }, context: { amount: major(ctx.db, positionOf(ctx.db, loan)?.principalOutstanding ?? 0) } })) {
    return { message: "Write-off submitted for approval.", pending: true };
  }
  return applyWriteOff(ctx, loan, reason);
}

function applyWriteOff(ctx: Ctx, loan: Loan, reason: string): CommandResult {
  const pos = positionOf(ctx.db, loan)!;
  const before = loan.status;
  loan.status = "WRITTEN_OFF";
  loan.closedAt = ctx.now;
  loan.writeOff = { by: ctx.actor.name, at: ctx.now, reason, principal: pos.principalOutstanding, interest: pos.interestOutstanding + pos.feeOutstanding, penalty: pos.penaltyOutstanding };
  audit(ctx, {
    action: "LOAN_WRITTEN_OFF",
    entityType: "Loan",
    entityId: loan.id,
    entityLabel: loan.ref,
    summary: `Written off principal ${formatMoney(ctx.db.config, pos.principalOutstanding)}, interest/fees ${formatMoney(ctx.db.config, pos.interestOutstanding + pos.feeOutstanding)}, penalties ${formatMoney(ctx.db.config, pos.penaltyOutstanding)}`,
    reason,
    changes: [{ field: "status", before, after: "WRITTEN_OFF" }],
  });
  return { message: `${loan.ref} written off.` };
}

// ---------------------------------------------------------------------------
// Maker-checker (Module 1.2)
// ---------------------------------------------------------------------------

export type RequestDecisionKind = RequestDecision["decision"];

/** Decide the current step of an approval request (approvals queue). `true` / `false` mean approve / reject. */
export function decideRequest(ctx: Ctx, requestId: string, decision: boolean | RequestDecisionKind, note?: string): CommandResult {
  const req = ctx.db.requests.find((r) => r.id === requestId);
  if (!req) throw new DomainError("Request not found.");
  const kind: RequestDecisionKind = typeof decision === "boolean" ? (decision ? "approved" : "rejected") : decision;
  guard(ctx, req.action === "LOAN_APPROVAL" ? "applications.approve" : "approvals.decide", `${req.action}_CHECK`, req.entityType, req.entityId, req.entityLabel);
  if (req.status !== "PENDING") throw new DomainError("This request has already been decided.");
  if (kind === "rejected" || kind === "returned") requireReason(ctx, note, kind === "rejected" ? "rejection" : "return");
  if (req.action === "LOAN_APPROVAL") {
    const loan = getLoan(ctx.db, req.entityId);
    if (kind === "approved") approvalLimitCheck(ctx, loan, (req.payload as { amount: Minor }).amount);
  }
  return decideStep(ctx, req, kind, note);
}

/** Applies one decision to a request's current step, then applies / unwinds the operation when it completes. */
function decideStep(ctx: Ctx, req: PendingRequest, kind: RequestDecisionKind, note?: string): CommandResult {
  if (!req.steps?.length) {
    // Requests created before multi-step workflows: a single checker step for anyone with approvals.decide.
    req.steps = [{ id: "legacy", name: "Checker approval", status: "current", mode: "any", approverRoles: ctx.db.roles.filter((r) => r.permissions.includes("approvals.decide")).map((r) => r.id), slaHours: 24, decisions: [], startedAt: req.createdAt }];
  }
  const role = roleOf(ctx.db, ctx.actor);
  const check = canDecide(ctx.db.config, req, ctx.actor.id, role?.id ?? "");
  if (!check.ok) block(ctx, `${req.action}_CHECK`, req.entityType, req.entityId, req.entityLabel, check.reason);
  if (kind === "recommended" && remainingSteps(req).length === 0) throw new DomainError("This is the final approval step — approve, return or reject.");
  const step = currentStep(req)!;
  const outcome = recordDecision(req, { actorId: ctx.actor.id, actor: ctx.actor.name, roleId: role?.id ?? "", decision: kind, comment: note, at: ctx.now });
  audit(ctx, {
    action: `${req.action}_STEP_${kind.toUpperCase()}`,
    entityType: req.entityType,
    entityId: req.entityId,
    entityLabel: req.entityLabel,
    summary: `${req.summary} — step "${step.name}" ${kind} by ${ctx.actor.name} (initiated by ${req.makerName})`,
    reason: note,
  });
  if (outcome === "PENDING") {
    const next = currentStep(req);
    return { message: next && next.id !== step.id ? `Step "${step.name}" ${kind}. Next: ${next.name}.` : `Co-sign recorded on "${step.name}".`, pending: true };
  }
  req.status = outcome;
  req.checkerId = ctx.actor.id;
  req.checkerName = ctx.actor.name;
  req.decidedAt = ctx.now;
  req.decisionNote = note;
  if (outcome === "REJECTED" || outcome === "RETURNED") {
    requestRejecters[req.action]?.(ctx, req, outcome, note);
    return { message: outcome === "REJECTED" ? "Request rejected." : "Request returned to the initiator." };
  }
  const apply = requestAppliers[req.action];
  if (!apply) return { message: "Approved." };
  return apply(ctx, req);
}

requestAppliers.PRODUCT_ACTIVATION = (ctx, req) => applyProductActivation(ctx, getProduct(ctx.db, req.entityId));
requestRejecters.PRODUCT_ACTIVATION = (ctx, req) => {
  const p = ctx.db.products.find((x) => x.id === req.entityId);
  if (p && p.status === "PENDING_ACTIVATION") p.status = "DRAFT";
};
requestAppliers.PENALTY_WAIVER = (ctx, req) => {
  const p = req.payload as { amount: Minor; reason: string };
  return applyWaiver(ctx, getLoan(ctx.db, req.entityId), p.amount, p.reason);
};
requestAppliers.REPAYMENT_REVERSAL = (ctx, req) => {
  const p = req.payload as { repaymentId: string; reason: string };
  return applyReversal(ctx, getLoan(ctx.db, req.entityId), p.repaymentId, p.reason);
};
requestAppliers.RESTRUCTURE = (ctx, req) => applyRestructure(ctx, getLoan(ctx.db, req.entityId), req.payload as unknown as RestructureInput);
requestAppliers.WRITE_OFF = (ctx, req) => applyWriteOff(ctx, getLoan(ctx.db, req.entityId), (req.payload as { reason: string }).reason);
requestAppliers.DISBURSEMENT = (ctx, req) => applyDisbursement(ctx, getLoan(ctx.db, req.entityId), req.payload as unknown as DisbursementInput);

// ---------------------------------------------------------------------------
// Configuration (Module 1.2.2)
// ---------------------------------------------------------------------------

export function configAudit(ctx: Ctx, entityId: string, summary: string, changes?: AuditEntry["changes"]) {
  audit(ctx, { action: "CONFIG_CHANGED", entityType: "Configuration", entityId, summary, changes });
}

export function updateSettings(ctx: Ctx, patch: Partial<SystemSettings>): CommandResult {
  guard(ctx, "config.manage", "CONFIG_CHANGE", "Configuration", "settings");
  const before = ctx.db.config.settings;
  const changes = (Object.keys(patch) as (keyof SystemSettings)[])
    .filter((k) => patch[k] !== undefined && patch[k] !== before[k])
    .map((k) => ({ field: k, before: String(before[k]), after: String(patch[k]) }));
  ctx.db.config.settings = { ...before, ...patch };
  configAudit(ctx, "settings", "Updated system parameters", changes);
  return { message: "Parameters saved." };
}

export function setBusinessDate(ctx: Ctx, date: IsoDate): CommandResult {
  guard(ctx, "config.manage", "CONFIG_CHANGE", "Configuration", "businessDate");
  const before = ctx.db.config.settings.businessDate;
  ctx.db.config.settings.businessDate = date;
  configAudit(ctx, "businessDate", `Business date moved from ${before} to ${date}`, [{ field: "businessDate", before, after: date }]);
  return evaluateDelinquency(ctx, { system: true });
}

export function upsertLookup(ctx: Ctx, category: LookupCategory, item: LookupItem): CommandResult {
  guard(ctx, "config.manage", "CONFIG_CHANGE", "Configuration", category);
  if (!item.code.trim() || !item.label.trim()) throw new DomainError("Code and label are required.");
  const list = ctx.db.config.lookups[category];
  const idx = list.findIndex((l) => l.code === item.code);
  if (idx >= 0) {
    const before = list[idx];
    list[idx] = item;
    configAudit(ctx, category, `Updated ${category} "${item.code}"`, diff(before, item, ["label", "status", "description"]));
  } else {
    list.push(item);
    configAudit(ctx, category, `Added ${category} "${item.code}" (${item.label})`);
  }
  return { message: "Saved." };
}

export function saveAgingBuckets(ctx: Ctx, buckets: AgingBucket[]): CommandResult {
  guard(ctx, "config.manage", "CONFIG_CHANGE", "Configuration", "agingBuckets");
  const sorted = [...buckets].sort((a, b) => a.minDpd - b.minDpd);
  for (let i = 0; i < sorted.length; i++) {
    const b = sorted[i];
    if (b.maxDpd !== null && b.maxDpd < b.minDpd) throw new DomainError(`Bucket "${b.label}" upper bound is below its lower bound.`);
    const next = sorted[i + 1];
    if (next && (b.maxDpd === null || next.minDpd !== b.maxDpd + 1)) throw new DomainError(`Buckets must be contiguous: "${b.label}" and "${next.label}" overlap or leave a gap.`);
  }
  if (sorted[0]?.minDpd !== 0) throw new DomainError("The first bucket must start at 0 DPD.");
  if (sorted[sorted.length - 1]?.maxDpd !== null) throw new DomainError("The last bucket must be open-ended.");
  ctx.db.config.agingBuckets = sorted;
  configAudit(ctx, "agingBuckets", `Aging buckets updated (${sorted.map((b) => b.label).join(", ")})`);
  return { message: "Aging buckets saved." };
}

/** Enables / disables the approval workflow for an operation type. */
export function setWorkflowEnabled(ctx: Ctx, action: WorkflowAction, enabled: boolean): CommandResult {
  guard(ctx, "workflows.manage", "CONFIG_CHANGE", "Configuration", "workflows");
  const w = ctx.db.config.workflows.find((x) => x.action === action);
  if (!w) throw new DomainError("Unknown workflow.");
  w.enabled = enabled;
  w.updatedAt = ctx.now;
  configAudit(ctx, "workflows", `Approval workflow "${w.name}" ${enabled ? "enabled" : "disabled"}`, [{ field: action, before: String(!enabled), after: String(enabled) }]);
  return { message: `${w.name} ${enabled ? "enabled" : "disabled"}.` };
}

/** @deprecated use setWorkflowEnabled */
export const setMakerChecker = setWorkflowEnabled;

/** Saves a workflow definition (steps, approver roles, SLAs, conditions). Running requests keep their snapshot. */
export function saveWorkflow(ctx: Ctx, def: WorkflowDefinition): CommandResult {
  guard(ctx, "workflows.manage", "CONFIG_CHANGE", "Configuration", "workflows");
  const errors = validateWorkflow(def, ctx.db.roles.map((r) => r.id));
  if (errors.length) throw new DomainError(errors.join(" "));
  const list = ctx.db.config.workflows;
  const idx = list.findIndex((w) => w.id === def.id);
  const version = idx >= 0 ? list[idx].version + 1 : 1;
  const next = { ...def, version, updatedAt: ctx.now };
  if (idx >= 0) list[idx] = next;
  else list.push(next);
  configAudit(ctx, "workflows", `Approval workflow "${def.name}" saved as version ${version}: ${def.steps.map((s) => s.name).join(" → ")}`);
  return { message: `${def.name} saved (version ${version}).` };
}

/** Updates a business rule value. */
export function setRule(ctx: Ctx, key: string, value: BusinessRuleValue): CommandResult {
  guard(ctx, "rules.manage", "CONFIG_CHANGE", "Configuration", key);
  const rule = ctx.db.config.rules.find((r) => r.key === key);
  if (!rule) throw new DomainError(`Unknown business rule "${key}".`);
  if (value === null && rule.type !== "number" && rule.type !== "money") throw new DomainError("A value is required.");
  if ((rule.type === "number" || rule.type === "percent" || rule.type === "money") && value !== null) {
    if (typeof value !== "number" || Number.isNaN(value)) throw new DomainError("Enter a valid number.");
    if (rule.min !== undefined && value < rule.min) throw new DomainError(`Minimum value is ${rule.min}.`);
    if (rule.max !== undefined && value > rule.max) throw new DomainError(`Maximum value is ${rule.max}.`);
  }
  if (rule.type === "enum" && !rule.options?.some((o) => o.value === value)) throw new DomainError("Select one of the allowed options.");
  const before = JSON.stringify(rule.value);
  rule.value = value;
  rule.changedBy = ctx.actor.name;
  rule.changedAt = ctx.now;
  configAudit(ctx, key, `Business rule "${rule.label}" changed`, [{ field: key, before, after: JSON.stringify(value) }]);
  return { message: `${rule.label} updated.` };
}

type BusinessRuleValue = import("./types").BusinessRule["value"];

export function saveKycRequirement(ctx: Ctx, req: KycRequirement): CommandResult {
  guard(ctx, "config.manage", "CONFIG_CHANGE", "Configuration", "kycRequirements");
  const list = ctx.db.config.kycRequirements;
  const idx = list.findIndex((k) => k.borrowerType === req.borrowerType);
  if (idx >= 0) list[idx] = req;
  else list.push(req);
  configAudit(ctx, "kycRequirements", `KYC requirements for ${req.borrowerType}: ${req.documentTypes.join(", ") || "none"}`);
  return { message: "KYC requirements saved." };
}

export function saveBureauProfile(ctx: Ctx, profile: BureauProfile): CommandResult {
  guard(ctx, "bureau.configure", "CONFIG_CHANGE", "Configuration", "bureau");
  if (profile.validityDays < 0) throw new DomainError("Report validity window cannot be negative.");
  const list = ctx.db.config.bureauProfiles;
  if (profile.active) list.forEach((p) => (p.active = p.id === profile.id));
  const idx = list.findIndex((p) => p.id === profile.id);
  const before = idx >= 0 ? list[idx] : undefined;
  if (idx >= 0) list[idx] = profile;
  else list.push(profile);
  configAudit(ctx, "bureau", `Credit bureau profile "${profile.name}" saved`, before ? diff(before, profile, ["active", "validityDays", "timeoutMs", "simulateOutage"]) : undefined);
  return { message: "Connector profile saved." };
}

export function saveRole(ctx: Ctx, role: Role): CommandResult {
  guard(ctx, "roles.manage", "ROLE_CHANGE", "Role", role.id, role.name);
  const idx = ctx.db.roles.findIndex((r) => r.id === role.id);
  const before = idx >= 0 ? ctx.db.roles[idx] : undefined;
  if (idx >= 0) ctx.db.roles[idx] = role;
  else ctx.db.roles.push(role);
  const changes = before ? diff(before, role, ["name", "approvalLimit", "status"]) : [];
  if (before) {
    const added = role.permissions.filter((p) => !before.permissions.includes(p));
    const removed = before.permissions.filter((p) => !role.permissions.includes(p));
    if (added.length) changes.push({ field: "permissions granted", before: "", after: added.join(", ") });
    if (removed.length) changes.push({ field: "permissions revoked", before: removed.join(", "), after: "" });
  }
  audit(ctx, { action: "ROLE_UPDATED", entityType: "Role", entityId: role.id, entityLabel: role.name, summary: `Role ${role.name} saved`, changes });
  return { message: `Role ${role.name} saved.` };
}

export function majorToMinor(db: Db, major: number): Minor {
  return toMinor(major, db.config.settings.minorUnits);
}

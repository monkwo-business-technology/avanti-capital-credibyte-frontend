/**
 * Application commands: every state change in the loan lifecycle. Each command checks permissions,
 * validates against configuration, applies maker-checker policy and writes the audit trail.
 * The same contract will be served by the backend API; the demo runs it in the browser.
 */
import { daysBetween } from "./dates";
import { bureauRulesApply, evaluateEligibility, scoreBandFor } from "./eligibility";
import { postDisbursementJournal, postPenaltyJournal, postRepaymentJournal, postRestructureJournal, postReversalJournal, postWaiverJournal, postWriteOffJournal, syncAllocationJournal } from "./journal";
import { computePosition, payoffQuote, penaltyFor, type LoanPosition } from "./ledger";
import { percentOf, toMajor, toMinor } from "./money";
import { ruleBool, ruleList, ruleNumber, ruleText } from "./rules";
import { canDecide, currentStep, instantiateSteps, recordDecision, remainingSteps, validateWorkflow, workflowFor } from "./workflow";
import { buildSchedule, frequencyMeta, upfrontFees } from "./schedule";
import { notificationEvent, whatsappContext } from "./notification-events";
import type {
  AgingBucket,
  ApprovalCondition,
  AuditEntry,
  Borrower,
  BusinessRule,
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
  NotificationTemplate,
  WhatsAppTemplate,
  RequestDecision,
  WorkflowAction,
  WorkflowDefinition,
  Minor,
  PendingRequest,
  ProductTerms,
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
  /**
   * Permissions granted for this invocation only, by a borrower self-service command that has already checked
   * the borrower's own permission and ownership (see portal.ts). Never set from request input.
   */
  grants?: readonly string[];
  /** Credit bureau connector for this invocation (TD-003); the deterministic demo connector when absent. */
  bureau?: BureauConnector;
};

/** One credit bureau inquiry: the active profile, the borrower and the request built from the profile's field mappings. */
export type BureauInquiry = { profile: BureauProfile; borrower: Borrower; request: Record<string, string> };
/** A connector's answer: the provider response (read through the field mappings) or a failure, plus the response time. */
export type BureauReply = { latencyMs: number; response?: unknown; failure?: { status: "UNAVAILABLE" | "ERROR"; reason: string } };
/**
 * Synchronous connector port. The backend resolves real (HTTP) replies before running the command and serves them
 * from here; see backend/src/bureau.
 */
export type BureauConnector = (inquiry: BureauInquiry) => BureauReply;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function roleOf(db: Db, user: User): Role | undefined {
  return db.roles.find((r) => r.id === user.roleId);
}

export function hasPermission(db: Db, user: User, permission: string): boolean {
  const role = roleOf(db, user);
  // A borrower self-service sign-in only ever holds self-service permissions, whatever its role grants.
  if (user.borrowerId && !permission.startsWith(PORTAL_PERMISSION_PREFIX)) return false;
  return !!role && role.status === "ACTIVE" && user.status === "ACTIVE" && role.permissions.includes(permission);
}

/** Prefix of the borrower self-service permissions (the only ones a borrower sign-in can hold). */
export const PORTAL_PERMISSION_PREFIX = "portal.";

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
  if (!ctx.grants?.includes(permission) && !hasPermission(ctx.db, ctx.actor, permission)) {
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

/** Refuses a code that is not an active item of the configured lookup list. */
export function requireActiveLookupCode(config: Config, category: LookupCategory, code: string | undefined, what: string): string {
  const item = (config.lookups[category] ?? []).find((l) => l.code === code && l.status === "ACTIVE");
  if (!item) throw new DomainError(`Select a configured ${what}.`);
  return item.code;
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

export const servicingStatuses = ["ACTIVE", "IN_ARREARS", "DELINQUENT", "RESTRUCTURED"] as const;
export const isServicing = (loan: Loan) => (servicingStatuses as readonly string[]).includes(loan.status);

export function agingBucketFor(config: Config, dpd: number): AgingBucket | undefined {
  return [...config.agingBuckets].sort((a, b) => a.minDpd - b.minDpd).find((b) => dpd >= b.minDpd && (b.maxDpd === null || dpd <= b.maxDpd));
}

/** Servicing status from a ledger position: settled → Closed; DPD at/over the delinquency threshold → Delinquent; past due below it → In Arrears. */
export function servicingStatusFor(db: Db, loan: Loan, pos: LoanPosition): Loan["status"] {
  if (pos.settled) return "CLOSED";
  if (pos.overdueAmount > 0 && pos.maxDpd >= ruleNumber(db.config, "loans.delinquency.minDpd")) return "DELINQUENT";
  if (pos.arrearsAmount > 0) return "IN_ARREARS";
  return loan.schedules.some((s) => s.reason.startsWith("Restructure")) ? "RESTRUCTURED" : "ACTIVE";
}

/** Re-derives repayment allocations and the servicing status from the ledger. */
export function refreshLoan(ctx: Ctx, loan: Loan) {
  const pos = positionOf(ctx.db, loan);
  if (!pos || !loan.disbursement) return;
  for (const r of loan.repayments) {
    const a = pos.allocations[r.id];
    if (a) r.allocation = a;
  }
  syncAllocationJournal(ctx, loan, activeSchedule(loan)?.version, today(ctx.db));
  if (!isServicing(loan) && loan.status !== "CLOSED") return;
  const before = loan.status;
  const next = servicingStatusFor(ctx.db, loan, pos);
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

export type BorrowerInput = Omit<Borrower, "id" | "ref" | "kycStatus" | "status" | "documents" | "createdAt" | "createdBy" | "riskTier" | "riskTierBasis" | "riskTierOverride">;

/** Borrower fields that a borrower type can make mandatory (borrowerTypes lookup meta `mandatoryFields`, comma-separated keys). */
export const borrowerFieldLabels: Record<string, string> = {
  name: "Name",
  primaryId: "Primary identification number",
  dateOfBirth: "Date of birth",
  operatingSince: "Operating since",
  phone: "Phone",
  whatsappNumber: "WhatsApp number",
  email: "Email",
  address: "Address",
  employer: "Employer / sector",
  monthlyIncome: "Monthly income",
  monthlyObligations: "Monthly obligations",
};

export function mandatoryBorrowerFields(config: Config, borrowerType: string): string[] {
  const type = config.lookups.borrowerTypes.find((t) => t.code === borrowerType);
  return String(type?.meta?.mandatoryFields ?? "")
    .split(",")
    .map((f) => f.trim())
    .filter((f) => f in borrowerFieldLabels);
}

export function validateBorrower(config: Config, input: BorrowerInput): string[] {
  const errors: string[] = [];
  if (!config.lookups.borrowerTypes.some((t) => t.code === input.type && t.status === "ACTIVE")) errors.push("Select a configured borrower type.");
  if (!input.primaryId.trim()) errors.push("Primary identification number is required.");
  for (const field of mandatoryBorrowerFields(config, input.type)) {
    const v = (input as Record<string, unknown>)[field];
    const missing = typeof v === "number" ? !(v > 0) : !String(v ?? "").trim();
    if (missing && field !== "primaryId") errors.push(`${borrowerFieldLabels[field]} is required.`);
  }
  if (input.monthlyIncome < 0 || input.monthlyObligations < 0) errors.push("Income and obligations cannot be negative.");
  const whatsapp = input.whatsappNumber?.trim();
  if (whatsapp && (!/^\+?[\d\s()-]+$/.test(whatsapp) || whatsapp.replace(/\D/g, "").length < 7)) errors.push("WhatsApp number must be a phone number (digits, optionally starting with +).");
  return errors;
}

function assertUniquePrimaryId(ctx: Ctx, primaryId: string, action: string, exceptId?: string) {
  if (ctx.db.borrowers.some((b) => b.id !== exceptId && b.primaryId.toLowerCase() === primaryId.toLowerCase())) {
    block(ctx, action, "Borrower", exceptId ?? primaryId, primaryId, `A borrower with primary ID "${primaryId}" already exists.`);
  }
}

export function createBorrower(ctx: Ctx, input: BorrowerInput): CommandResult {
  guard(ctx, "borrowers.create", "BORROWER_CREATE", "Borrower");
  const primaryId = input.primaryId.trim();
  if (!primaryId) throw new DomainError("Primary identification number is required.");
  assertUniquePrimaryId(ctx, primaryId, "BORROWER_CREATE");
  const errors = validateBorrower(ctx.db.config, { ...input, primaryId });
  if (errors.length) throw new DomainError(errors.join(" "));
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
  refreshRiskTier(ctx, borrower, { silent: true });
  return { message: `Borrower ${borrower.ref} created with KYC status Pending.`, id: borrower.id };
}

/** Edits a borrower profile (identity, contact, financial declarations); every changed field is audited. */
export function updateBorrower(ctx: Ctx, borrowerId: string, input: BorrowerInput): CommandResult {
  const b = getBorrower(ctx.db, borrowerId);
  guard(ctx, "borrowers.edit", "BORROWER_UPDATE", "Borrower", b.id, b.ref);
  const primaryId = input.primaryId.trim();
  if (primaryId) assertUniquePrimaryId(ctx, primaryId, "BORROWER_UPDATE", b.id);
  const errors = validateBorrower(ctx.db.config, { ...input, primaryId });
  if (errors.length) throw new DomainError(errors.join(" "));
  const next: Borrower = { ...b, ...input, primaryId };
  const changes = diff(b, next, ["type", "name", "primaryId", "dateOfBirth", "operatingSince", "phone", "whatsappNumber", "email", "address", "employer", "monthlyIncome", "monthlyObligations", "accountOfficerId"]);
  if (!changes.length) return { message: "No changes to save." };
  Object.assign(b, next);
  audit(ctx, { action: "BORROWER_UPDATED", entityType: "Borrower", entityId: b.id, entityLabel: b.ref, summary: `Updated borrower ${b.name} (${b.ref})`, changes });
  recomputeKyc(ctx, b);
  refreshRiskTier(ctx, b);
  return { message: `Borrower ${b.ref} updated.`, id: b.id };
}

/** Stored-file details; set only by the API after it has stored the file (never accepted from command callers). */
export type StoredFile = { storageKey?: string; contentType?: string; sha256?: string };
export type DocumentUploadInput = { typeCode: string; fileName: string; size: number; expiresOn?: IsoDate } & StoredFile;

/** Size and content-type limits for uploaded documents (rules documents.maxSizeBytes / documents.allowedContentTypes). */
export function checkDocumentFile(config: Config, file: { size: number; contentType?: string }) {
  const max = ruleNumber(config, "documents.maxSizeBytes");
  if (file.size > max) throw new DomainError(`The file is larger than the ${Math.floor(max / 1024)} KB limit.`);
  if (file.contentType !== undefined && !ruleList(config, "documents.allowedContentTypes").includes(file.contentType)) {
    throw new DomainError(`Files of type "${file.contentType}" are not accepted.`);
  }
}

export function uploadBorrowerDocument(ctx: Ctx, borrowerId: string, doc: DocumentUploadInput): CommandResult {
  const b = getBorrower(ctx.db, borrowerId);
  guard(ctx, "borrowers.documents.upload", "KYC_DOCUMENT_UPLOAD", "Borrower", b.id, b.ref);
  if (!ctx.db.config.lookups.documentTypes.some((t) => t.code === doc.typeCode && t.status === "ACTIVE")) {
    throw new DomainError(`"${doc.typeCode}" is not a configured document type.`);
  }
  checkDocumentFile(ctx.db.config, doc);
  if (doc.expiresOn && doc.expiresOn <= today(ctx.db)) throw new DomainError("This document has already expired; upload a current one.");
  b.documents.push({ id: newId(ctx.db, "doc"), ...doc, status: "PENDING", uploadedAt: ctx.now, uploadedBy: ctx.actor.name, uploadedById: ctx.actor.id });
  audit(ctx, { action: "KYC_DOCUMENT_UPLOADED", entityType: "Borrower", entityId: b.id, entityLabel: b.ref, summary: `Uploaded ${lookupLabel(ctx.db.config, "documentTypes", doc.typeCode)} (${doc.fileName})${doc.expiresOn ? `, valid until ${doc.expiresOn}` : ""}` });
  recomputeKyc(ctx, b);
  return { message: "Document uploaded." };
}

/** Marks documents whose validity has passed (business date after `expiresOn`) as Expired and rolls KYC up. Deterministic; run when the business date moves. */
export function expireKycDocuments(ctx: Ctx): number {
  const asOf = today(ctx.db);
  let expired = 0;
  for (const b of ctx.db.borrowers) {
    let changed = false;
    for (const d of b.documents) {
      if (!d.expiresOn || d.expiresOn >= asOf || d.status === "EXPIRED" || d.status === "REJECTED") continue;
      const before = d.status;
      d.status = "EXPIRED";
      d.note = `Validity ended ${d.expiresOn}`;
      audit(ctx, {
        action: "KYC_DOCUMENT_EXPIRED",
        entityType: "Borrower",
        entityId: b.id,
        entityLabel: b.ref,
        summary: `${lookupLabel(ctx.db.config, "documentTypes", d.typeCode)} expired (valid until ${d.expiresOn})`,
        changes: [{ field: "documentStatus", before, after: "EXPIRED" }],
      });
      expired += 1;
      changed = true;
    }
    if (changed) recomputeKyc(ctx, b);
  }
  return expired;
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
  if (d.uploadedById === ctx.actor.id && ruleBool(ctx.db.config, "kyc.sod.uploaderCannotVerify")) {
    block(ctx, "KYC_DOCUMENT_VERIFY", "Borrower", b.id, b.ref, "You uploaded this document; a different user must verify it.");
  }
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

/**
 * Computes a borrower's risk tier from the riskTiers lookup (PRD 2.2.1). Each active tier may set meta `minScore`
 * (latest successful bureau score must be at least this) and `maxDti` (declared obligations / income, percent, at
 * most this); tiers are tried in list order and the first whose criteria all hold wins. No match = not rated.
 */
export function computeRiskTier(db: Db, b: Borrower): { tier?: string; basis: string } {
  const report = db.bureauReports
    .filter((r) => r.borrowerId === b.id && r.status === "SUCCESS" && r.score !== undefined)
    .sort((x, y) => y.inquiredAt.localeCompare(x.inquiredAt))[0];
  const score = report?.score;
  const dti = b.monthlyIncome > 0 ? (b.monthlyObligations / b.monthlyIncome) * 100 : undefined;
  const num = (v: string | number | undefined) => (v === undefined || v === "" ? undefined : Number(v));
  for (const t of db.config.lookups.riskTiers.filter((x) => x.status === "ACTIVE")) {
    const minScore = num(t.meta?.minScore);
    const maxDti = num(t.meta?.maxDti);
    if (minScore === undefined && maxDti === undefined) continue;
    if (minScore !== undefined && (score === undefined || score < minScore)) continue;
    if (maxDti !== undefined && (dti === undefined || dti > maxDti)) continue;
    const parts = [score !== undefined ? `bureau score ${score}` : undefined, dti !== undefined ? `DTI ${dti.toFixed(1)}%` : undefined].filter(Boolean);
    return { tier: t.code, basis: `Computed from ${parts.join(" and ") || "configured tier rules"}` };
  }
  return { basis: score === undefined ? "Not rated: no successful bureau report" : "Not rated: no configured tier matches" };
}

/** Re-derives the effective tier (manual override wins) and audits a change. */
export function refreshRiskTier(ctx: Ctx, b: Borrower, opts: { silent?: boolean } = {}) {
  const computed = computeRiskTier(ctx.db, b);
  const tier = b.riskTierOverride?.tier ?? computed.tier;
  const basis = b.riskTierOverride ? `Manual override by ${b.riskTierOverride.by}: ${b.riskTierOverride.reason}` : computed.basis;
  const before = b.riskTier;
  b.riskTier = tier;
  b.riskTierBasis = basis;
  if (before !== tier && !opts.silent) {
    audit(ctx, { action: "RISK_TIER_CHANGED", entityType: "Borrower", entityId: b.id, entityLabel: b.ref, summary: `Risk tier changed to ${tier ? lookupLabel(ctx.db.config, "riskTiers", tier) : "not rated"} (${basis})`, changes: [{ field: "riskTier", before: before ?? "", after: tier ?? "" }] });
  }
}

/** Sets (tier) or clears (null) a manual risk-tier override; a reason is mandatory either way. */
export function overrideRiskTier(ctx: Ctx, borrowerId: string, tier: string | null, reason: string): CommandResult {
  const b = getBorrower(ctx.db, borrowerId);
  guard(ctx, "borrowers.riskTier.override", "RISK_TIER_OVERRIDE", "Borrower", b.id, b.ref);
  const text = requireReason(ctx, reason, "risk tier override");
  if (tier !== null && !ctx.db.config.lookups.riskTiers.some((t) => t.code === tier && t.status === "ACTIVE")) throw new DomainError("Select a configured risk tier.");
  const before = b.riskTier;
  b.riskTierOverride = tier === null ? undefined : { tier, reason: text, by: ctx.actor.name, at: ctx.now };
  refreshRiskTier(ctx, b, { silent: true });
  audit(ctx, {
    action: tier === null ? "RISK_TIER_OVERRIDE_CLEARED" : "RISK_TIER_OVERRIDDEN",
    entityType: "Borrower",
    entityId: b.id,
    entityLabel: b.ref,
    summary: tier === null ? "Manual risk tier override removed; tier is computed again" : `Risk tier manually set to ${lookupLabel(ctx.db.config, "riskTiers", tier)}`,
    changes: [{ field: "riskTier", before: before ?? "", after: b.riskTier ?? "" }],
    reason: text,
  });
  return { message: tier === null ? "Risk tier override removed." : "Risk tier overridden." };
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
  if (!lookupAvailable(config, "repaymentFrequencies", p.frequency)) errors.push("Select a configured repayment frequency.");
  if (!lookupAvailable(config, "interestMethods", p.interestMethod)) errors.push("Select a configured interest method.");
  const e = p.eligibility;
  if (e.minAge !== null && e.maxAge !== null && e.minAge > e.maxAge) errors.push("Minimum age cannot exceed maximum age.");
  if ((p.firstRepaymentGraceDays ?? 0) < 0) errors.push("First repayment grace cannot be negative.");
  if (p.tenureUnit && !config.lookups.tenorUnits.some((u) => u.code === p.tenureUnit)) errors.push("Select a configured tenure unit.");
  if (e.minOperatingYears != null && e.minOperatingYears < 0) errors.push("Minimum operating tenure cannot be negative.");
  if (e.maxExposure != null && e.maxExposure <= 0) errors.push("Exposure cap must be greater than zero.");
  if (e.bureauValidityDays != null && e.bureauValidityDays < 0) errors.push("Report validity window cannot be negative.");
  if (e.collateralCoverageRatio != null && e.collateralCoverageRatio <= 0) errors.push("Collateral coverage ratio must be greater than zero.");
  const docTypes = config.lookups.documentTypes;
  if ((e.requiredLoanDocuments ?? []).some((t) => !docTypes.some((d) => d.code === t))) errors.push("Required loan documents must be configured document types.");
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
    // Drafts are edited freely; changes to a live (or activating) product need dual control (PRD 3.3).
    if (existing.status === "ACTIVE" || existing.status === "PENDING_ACTIVATION") {
      const pending = governedChange(ctx, { kind: "product", product: { ...product, id: existing.id } }, "LoanProduct", existing.id, existing.code, `Change product ${existing.code}`);
      if (pending) return { ...pending, id: existing.id };
    }
    return applyProductSave(ctx, existing, product);
  }
  const created: LoanProduct = { ...product, id: newId(ctx.db, "prd"), status: "DRAFT", version: 1, updatedAt: ctx.now };
  ctx.db.products.push(created);
  audit(ctx, { action: "PRODUCT_CREATED", entityType: "LoanProduct", entityId: created.id, entityLabel: created.code, summary: `Created product ${created.code} as Draft` });
  return { message: `Product ${created.code} saved as Draft.`, id: created.id };
}

/**
 * Saves a product version. A version whose effective date is after the business date is held on the product as
 * `scheduled` (new applications keep using the current version until then — PRD 3.1); existing loans always keep
 * their contracted terms.
 */
function applyProductSave(ctx: Ctx, existing: LoanProduct, product: LoanProduct): CommandResult {
  const { scheduled: _ignored, ...next } = product;
  void _ignored;
  if (existing.status === "ACTIVE" && next.effectiveFrom > today(ctx.db)) {
    existing.scheduled = { product: { ...next, id: existing.id }, requestedBy: ctx.actor.name, requestedAt: ctx.now };
    audit(ctx, {
      action: "PRODUCT_CHANGE_SCHEDULED",
      entityType: "LoanProduct",
      entityId: existing.id,
      entityLabel: existing.code,
      summary: `Product ${existing.code} change scheduled to take effect on ${next.effectiveFrom}`,
      changes: diffAll(existing, next, productDiffIgnore),
    });
    return { message: `Product ${existing.code} change scheduled for ${next.effectiveFrom}.`, id: existing.id };
  }
  const changes = diffAll(existing, next, productDiffIgnore);
  // Status only changes through activation / deactivation (and their approval workflow), never through a save.
  Object.assign(existing, next, { id: existing.id, status: existing.status, version: existing.version + 1, updatedAt: ctx.now });
  delete existing.scheduled;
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

const productDiffIgnore = ["id", "status", "version", "updatedAt", "scheduled"];

const auditValue = (v: unknown) => (v === undefined ? "" : typeof v === "object" && v !== null ? JSON.stringify(v) : String(v));

function diff<T extends object>(before: T, after: T, keys: (keyof T)[]) {
  return keys
    .filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]))
    .map((k) => ({ field: String(k), before: auditValue(before[k]), after: auditValue(after[k]) }));
}

/** Before/after of every field that changed (nested values compared and recorded as JSON). */
function diffAll(before: object, after: object, ignore: string[] = []) {
  const b = before as Record<string, unknown>;
  const a = after as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])].filter((k) => !ignore.includes(k));
  return diff(b, a, keys);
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
  const tenureUnit = product.tenureUnit ? lookupLabel(db.config, "tenorUnits", product.tenureUnit).toLowerCase() : "installments";
  if (!Number.isInteger(input.tenure) || input.tenure > product.tenureMax || input.tenure < product.tenureMin) errors.push(`Tenure must be between ${product.tenureMin} and ${product.tenureMax} ${tenureUnit}.`);
  if (!input.purpose) errors.push("Select the loan purpose.");
  else if (!db.config.lookups.loanPurposes.some((p) => p.code === input.purpose && p.status === "ACTIVE")) errors.push("Select a configured loan purpose.");
  if (input.annualRate !== undefined && input.annualRate !== product.annualRate) {
    const min = product.annualRateMin ?? null;
    const max = product.annualRateMax ?? null;
    if (min === null && max === null) errors.push(`Product ${product.code} has a fixed rate of ${product.annualRate}% p.a.`);
    else if ((min !== null && input.annualRate < min) || (max !== null && input.annualRate > max)) errors.push(`Rate must be between ${min ?? "—"}% and ${max ?? "—"}% p.a.`);
  }
  return errors;
}

export function previewSchedule(db: Db, product: Pick<LoanProduct, "frequency" | "interestMethod" | "annualRate" | "fees" | "firstRepaymentGraceDays" | "tenureUnit">, amount: Minor, tenure: number, startDate?: IsoDate) {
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
    terms: contractTerms(product, input.annualRate),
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

/** Terms contracted from the product when an application is created or edited (later product edits don't change them). */
function contractTerms(product: LoanProduct, annualRate?: number): ProductTerms {
  return {
    currency: product.currency,
    frequency: product.frequency,
    interestMethod: product.interestMethod,
    annualRate: annualRate ?? product.annualRate,
    gracePeriodDays: product.gracePeriodDays,
    ...(product.firstRepaymentGraceDays ? { firstRepaymentGraceDays: product.firstRepaymentGraceDays } : {}),
    ...(product.tenureUnit ? { tenureUnit: product.tenureUnit } : {}),
    fees: structuredClone(product.fees),
    penalty: { ...product.penalty },
    waterfall: [...product.waterfall],
  };
}

export type ApplicationUpdate = Partial<Omit<ApplicationInput, "borrowerId">>;

/**
 * Edits a draft or returned application (PRD 3.5 "Returned for Modification"): revalidates against the product,
 * re-contracts the product terms, regenerates any schedule preview and audits the field changes. Submit again to
 * send it back to underwriting.
 */
export function updateApplication(ctx: Ctx, loanId: string, patch: ApplicationUpdate): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "applications.create", "APPLICATION_UPDATE", "Loan", loan.id, loan.ref);
  if (loan.status !== "DRAFT" && loan.status !== "RETURNED") throw new DomainError(`Only draft or returned applications can be edited (current: ${loan.status}).`);
  const productChanged = patch.productId !== undefined && patch.productId !== loan.productId;
  const currentRate = loan.terms.annualRate;
  const next: ApplicationInput = {
    borrowerId: loan.borrowerId,
    productId: patch.productId ?? loan.productId,
    amount: patch.amount ?? loan.requestedAmount,
    tenure: patch.tenure ?? loan.tenure,
    purpose: patch.purpose ?? loan.purpose,
    annualRate: patch.annualRate ?? (productChanged ? undefined : currentRate),
    accountOfficerId: patch.accountOfficerId ?? loan.accountOfficerId,
  };
  const product = getProduct(ctx.db, next.productId);
  const errors = validateApplication(ctx.db, { ...next, annualRate: next.annualRate === product.annualRate ? undefined : next.annualRate });
  if (errors.length) block(ctx, "APPLICATION_UPDATE", "Loan", loan.id, loan.ref, errors.join(" "));
  const before = { product: loan.productCode, amount: loan.requestedAmount, tenure: loan.tenure, purpose: loan.purpose, rate: currentRate, officer: loan.accountOfficerId };
  if (productChanged || next.annualRate !== currentRate) {
    loan.productId = product.id;
    loan.productCode = product.code;
    loan.productName = product.name;
    loan.terms = contractTerms(product, next.annualRate);
  }
  loan.requestedAmount = next.amount;
  loan.tenure = next.tenure;
  loan.purpose = next.purpose;
  loan.accountOfficerId = next.accountOfficerId;
  if (loan.schedules.length) setPreview(ctx, loan, loan.requestedAmount, loan.tenure, "Application preview (edited)");
  const money = (m: Minor) => formatMoney(ctx.db.config, m);
  const changes = [
    { field: "product", before: before.product, after: loan.productCode },
    { field: "requestedAmount", before: money(before.amount), after: money(loan.requestedAmount) },
    { field: "tenure", before: String(before.tenure), after: String(loan.tenure) },
    { field: "purpose", before: before.purpose, after: loan.purpose },
    { field: "annualRate", before: String(before.rate), after: String(loan.terms.annualRate) },
    { field: "accountOfficerId", before: before.officer ?? "", after: loan.accountOfficerId ?? "" },
  ].filter((c) => c.before !== c.after);
  if (!changes.length) return { message: "No changes to save." };
  audit(ctx, { action: "APPLICATION_UPDATED", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Application ${loan.ref} edited (${changes.map((c) => c.field).join(", ")})`, changes });
  return { message: `Application ${loan.ref} updated.${loan.status === "RETURNED" ? " Submit it again to send it back for review." : ""}` };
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

/** Report fields read from a connector response through the profile's field mappings ("report.<path>"). */
const BUREAU_REPORT_FIELDS = ["bureauRef", "score", "defaults", "delinquencies", "accounts", "externalDebt", "externalMonthlyObligation"] as const;
type BureauReportField = (typeof BUREAU_REPORT_FIELDS)[number];

function readPath(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);
}

function writePath(obj: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split(".");
  let o = obj;
  for (const k of keys.slice(0, -1)) o = (o[k] ??= {}) as Record<string, unknown>;
  o[keys[keys.length - 1]] = value;
}

/** Response path of a report field: the profile mapping when it points into the report, else `report.<field>`. */
function bureauResponsePath(profile: BureauProfile, field: BureauReportField): string {
  const mapped = profile.fieldMappings[field];
  return mapped?.startsWith("report.") ? mapped : `report.${field}`;
}

/** Inquiry request built from the profile's field mappings whose source is a borrower field ("borrower.<field>"). */
function bureauRequest(profile: BureauProfile, borrower: Borrower): Record<string, string> {
  const request: Record<string, string> = {};
  for (const [key, source] of Object.entries(profile.fieldMappings)) {
    if (!source.startsWith("borrower.")) continue;
    const value = (borrower as Record<string, unknown>)[source.slice("borrower.".length)];
    if (value !== undefined && value !== null && value !== "") request[key] = String(value);
  }
  request.identifier ??= borrower.primaryId;
  return request;
}

/**
 * Deterministic demo connector (TD-003): answers in the provider format described by the profile's field mappings,
 * seeded from the request identifier, with a simulated response time that is checked against the profile timeout.
 */
function mockBureauResponse(config: Config, { profile, borrower, request }: BureauInquiry): BureauReply {
  const identifier = request.identifier;
  let h = 0;
  for (const ch of identifier) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const overrides = profile.mockResponses.find((m) => m.primaryId === identifier);
  const score = overrides?.score ?? 560 + (h % 260);
  const defaults = overrides?.defaults ?? (score < 600 ? 1 + (h % 2) : 0);
  const incomeFactor = (h % 30) / 100;
  const externalMonthlyObligation = Math.round(borrower.monthlyIncome * incomeFactor);
  const values: Record<BureauReportField, string | number> = {
    bureauRef: `${config.settings.loanRefPrefix}CB-${(h % 1_000_000).toString().padStart(6, "0")}`,
    score,
    defaults,
    delinquencies: defaults + (score < 650 ? 1 : 0),
    accounts: 1 + (h % 6),
    externalMonthlyObligation,
    externalDebt: externalMonthlyObligation * 12,
  };
  const response: Record<string, unknown> = {};
  for (const field of BUREAU_REPORT_FIELDS) writePath(response, bureauResponsePath(profile, field), values[field]);
  return { latencyMs: overrides?.latencyMs ?? 150 + (h % 1850), response };
}

/**
 * Credit Bureau Check connector (PRD 4.2.1). Reuses an unexpired successful report inside the configured
 * validity window unless a fresh pull is forced; records the inquiry and audits it.
 */
export function bureauCheck(
  ctx: Ctx,
  borrowerId: string,
  opts: { trigger: "AUTOMATED" | "MANUAL"; loanId?: string; forceFresh?: boolean; validityDays?: number | null },
): { report: BureauReport; reused: boolean } {
  const borrower = getBorrower(ctx.db, borrowerId);
  if (opts.trigger === "MANUAL") guard(ctx, "bureau.check", "BUREAU_CHECK", "Borrower", borrower.id, borrower.ref);
  const profile = activeBureauProfile(ctx.db.config);
  if (!profile) throw new DomainError("No active credit bureau connector profile is configured.");
  if (!opts.forceFresh) {
    const validityDays = opts.validityDays ?? profile.validityDays;
    const valid = ctx.db.bureauReports
      .filter((r) => r.borrowerId === borrowerId && r.status === "SUCCESS")
      .sort((a, b) => b.inquiredAt.localeCompare(a.inquiredAt))
      .find((r) => daysBetween(r.inquiredAt.slice(0, 10), today(ctx.db)) <= validityDays);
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
  const request = bureauRequest(profile, borrower);
  const inquiry: BureauInquiry = { profile, borrower, request };
  const reply = profile.simulateOutage ? undefined : ctx.bureau ? ctx.bureau(inquiry) : mockBureauResponse(ctx.db.config, inquiry);
  if (!reply) {
    report = { ...base, status: "UNAVAILABLE", summary: { reason: "Connector unavailable" } };
  } else if (reply.failure) {
    report = { ...base, status: reply.failure.status, latencyMs: reply.latencyMs, summary: { ...request, reason: reply.failure.reason } };
  } else if (reply.latencyMs > profile.timeoutMs) {
    report = { ...base, status: "UNAVAILABLE", latencyMs: reply.latencyMs, summary: { reason: `Timed out after ${profile.timeoutMs} ms` } };
  } else {
    const read = (field: BureauReportField) => readPath(reply.response, bureauResponsePath(profile, field));
    const num = (field: BureauReportField) => {
      const v = Number(read(field));
      return Number.isFinite(v) ? v : undefined;
    };
    const summary: Record<string, string | number> = { ...request };
    for (const field of BUREAU_REPORT_FIELDS) {
      const v = read(field);
      if (typeof v === "string" || typeof v === "number") summary[field] = v;
    }
    const score = num("score");
    report = {
      ...base,
      bureauRef: read("bureauRef") === undefined ? undefined : String(read("bureauRef")),
      score,
      defaults: num("defaults"),
      delinquencies: num("delinquencies"),
      accounts: num("accounts"),
      externalDebt: num("externalDebt"),
      externalMonthlyObligation: num("externalMonthlyObligation"),
      riskBand: scoreBandFor(profile.scoreBands, score)?.label,
      latencyMs: reply.latencyMs,
      summary,
      raw: JSON.stringify(reply.response),
    };
    if (report.score === undefined) report = { ...report, status: "ERROR", summary: { ...summary, reason: "Response has no credit score at the mapped field" } };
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
        : `${opts.trigger === "MANUAL" ? "Manual" : "Automated"} credit bureau check via ${profile.name}: ${report.status === "ERROR" ? "Error" : "Unavailable"} / Pending Retry (${report.summary?.reason ?? "no response"})`,
  });
  refreshRiskTier(ctx, borrower);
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
  if (bureauRulesApply(rules)) {
    const { report } = bureauCheck(ctx, borrower.id, { trigger, loanId: loan.id, forceFresh: opts.forceFreshBureau, validityDays: rules.bureauValidityDays });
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
    operatingTenureApplies: String(borrowerType?.meta?.operatingTenureApplies ?? "false") === "true",
    existingExposure: others.reduce((a, l) => a + (positionOf(ctx.db, l)?.principalOutstanding ?? 0), 0),
    scoreBands: ctx.db.config.bureauProfiles.find((p) => p.id === bureau?.profileId)?.scoreBands,
    loanDocuments: loan.documents,
    documentLabel: (code) => lookupLabel(ctx.db.config, "documentTypes", code),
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
  if (getProduct(ctx.db, loan.productId).eligibility.automatedOnReview) {
    const ev = runEligibility(ctx, loan.id, "AUTOMATED");
    return { message: `${loan.ref} is now under review. Automated eligibility: ${ev.overall}.` };
  }
  return { message: `${loan.ref} is now under review.` };
}

/**
 * Retries an Unavailable / Pending Retry bureau inquiry (PRD 4.2.1): pulls a fresh report, links the retry to the
 * failed inquiry and, when the linked application is still in underwriting, re-evaluates eligibility on it.
 */
export function retryBureauCheck(ctx: Ctx, reportId: string): CommandResult & { reportId: string } {
  const failed = ctx.db.bureauReports.find((r) => r.id === reportId);
  if (!failed) throw new DomainError("Credit bureau inquiry not found.");
  const borrower = getBorrower(ctx.db, failed.borrowerId);
  guard(ctx, "bureau.check", "BUREAU_RETRY", "Borrower", borrower.id, borrower.ref);
  if (failed.status === "SUCCESS") throw new DomainError("Only unavailable or failed inquiries can be retried.");
  if (failed.retriedBy) throw new DomainError("This inquiry has already been retried.");
  const { report } = bureauCheck(ctx, borrower.id, { trigger: "MANUAL", loanId: failed.loanId, forceFresh: true });
  failed.retriedBy = report.id;
  audit(ctx, { action: "BUREAU_RETRY", entityType: "Borrower", entityId: borrower.id, entityLabel: borrower.ref, summary: `Retried credit bureau inquiry ${failed.id}: ${report.status === "SUCCESS" ? `score ${report.score}` : "still unavailable"}` });
  const loan = failed.loanId ? ctx.db.loans.find((l) => l.id === failed.loanId) : undefined;
  const trigger = failed.trigger === "AUTOMATED" ? "AUTOMATED" : hasPermission(ctx.db, ctx.actor, "applications.review") ? "MANUAL" : null;
  if (report.status === "SUCCESS" && trigger && loan && (loan.status === "SUBMITTED" || loan.status === "UNDER_REVIEW")) {
    loan.bureauReportId = report.id;
    const ev = runEligibility(ctx, loan.id, trigger);
    return { message: `Credit score ${report.score}; eligibility re-evaluated: ${ev.overall}.`, reportId: report.id };
  }
  return { message: report.status === "SUCCESS" ? `Credit score ${report.score} (${report.bureauName}).` : "Bureau still unavailable — pending retry.", reportId: report.id };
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

/** Attaches a loan-specific document to an application (PRD 4.2.4; metadata only — file storage is TD-004). */
export function uploadLoanDocument(ctx: Ctx, loanId: string, doc: { typeCode: string; fileName: string; size: number } & StoredFile): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "applications.create", "LOAN_DOCUMENT_UPLOAD", "Loan", loan.id, loan.ref);
  if (loan.disbursement || ["REJECTED", "CANCELLED"].includes(loan.status)) throw new DomainError("Documents can only be attached to applications before disbursement.");
  if (!ctx.db.config.lookups.documentTypes.some((t) => t.code === doc.typeCode && t.status === "ACTIVE")) throw new DomainError("Select a configured document type.");
  if (!doc.fileName.trim()) throw new DomainError("A file name is required.");
  checkDocumentFile(ctx.db.config, doc);
  const id = newId(ctx.db, "ldoc");
  const stored: StoredFile = doc.storageKey ? { storageKey: doc.storageKey, contentType: doc.contentType, sha256: doc.sha256 } : {};
  loan.documents.push({ id, typeCode: doc.typeCode, fileName: doc.fileName.trim(), size: doc.size, status: "PENDING", uploadedAt: ctx.now, uploadedBy: ctx.actor.name, uploadedById: ctx.actor.id, ...stored });
  audit(ctx, { action: "LOAN_DOCUMENT_UPLOADED", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Attached ${lookupLabel(ctx.db.config, "documentTypes", doc.typeCode)} (${doc.fileName.trim()})` });
  return { message: "Document attached.", id };
}

/** Verifies / rejects a loan document; the uploader cannot verify their own upload (segregation of duties). */
export function setLoanDocumentStatus(ctx: Ctx, loanId: string, documentId: string, status: "VERIFIED" | "REJECTED" | "EXPIRED", note?: string): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "applications.review", "LOAN_DOCUMENT_VERIFY", "Loan", loan.id, loan.ref);
  const doc = loan.documents.find((d) => d.id === documentId);
  if (!doc) throw new DomainError("Document not found.");
  if (doc.uploadedById && doc.uploadedById === ctx.actor.id) block(ctx, "LOAN_DOCUMENT_VERIFY", "Loan", loan.id, loan.ref, "You uploaded this document; a different user must verify it.");
  const text = status === "VERIFIED" ? note?.trim() || undefined : requireReason(ctx, note, status === "REJECTED" ? "rejection" : "expiry");
  const before = doc.status;
  doc.status = status;
  doc.verifiedBy = ctx.actor.name;
  doc.verifiedAt = ctx.now;
  doc.note = text;
  audit(ctx, {
    action: "LOAN_DOCUMENT_STATUS",
    entityType: "Loan",
    entityId: loan.id,
    entityLabel: loan.ref,
    summary: `${lookupLabel(ctx.db.config, "documentTypes", doc.typeCode)} marked ${status}`,
    reason: text,
    changes: [{ field: "status", before, after: status }],
  });
  return { message: `Document marked ${status.toLowerCase()}.` };
}

/** Approval conditions from the decision text: one condition per non-empty line. */
function parseApprovalConditions(ctx: Ctx, text: string | undefined): ApprovalCondition[] {
  return (text ?? "")
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter(Boolean)
    .map((t) => ({ id: newId(ctx.db, "cond"), text: t, satisfied: false }));
}

/** Marks an approval condition as satisfied before disbursement (PRD 4.3.1 / 5.1.1). */
export function satisfyApprovalCondition(ctx: Ctx, loanId: string, conditionId: string, note?: string): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "disbursements.execute", "APPROVAL_CONDITION_SATISFIED", "Loan", loan.id, loan.ref);
  if (loan.status !== "APPROVED") throw new DomainError("Conditions can only be satisfied on approved loans awaiting disbursement.");
  const c = loan.conditions?.find((x) => x.id === conditionId);
  if (!c) throw new DomainError("Condition not found.");
  if (c.satisfied) throw new DomainError("This condition is already satisfied.");
  c.satisfied = true;
  c.satisfiedBy = ctx.actor.name;
  c.satisfiedAt = ctx.now;
  c.note = note?.trim() || undefined;
  audit(ctx, { action: "APPROVAL_CONDITION_SATISFIED", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Approval condition satisfied: ${c.text}`, reason: c.note });
  return { message: "Condition marked satisfied." };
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
  const conditions = parseApprovalConditions(ctx, terms.conditions);
  if (conditions.length) loan.conditions = conditions;
  else delete loan.conditions;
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
  const conditions = approvalConditions(loan);
  const openConditions = conditions.filter((c) => !c.satisfied);
  return [
    { label: "Loan approved", ok: loan.status === "APPROVED", detail: `Status ${loan.status}` },
    { label: "Borrower KYC verified", ok: borrower?.kycStatus === "VERIFIED", detail: `KYC ${borrower?.kycStatus ?? "unknown"}` },
    {
      label: "Eligibility satisfied",
      ok: eligibilityOk,
      detail: loan.signOff ? `Signed off ${loan.signOff.outcome} by ${loan.signOff.by}` : ev ? `System result ${ev.overall}` : "Not evaluated",
    },
    { label: "Collateral requirement", ok: collateralOk, detail: collateralNeeded ? (collateralOk ? "Verified collateral on file" : "Verified collateral required") : "Not required" },
    {
      label: "Approval conditions satisfied",
      ok: openConditions.length === 0,
      detail: conditions.length ? (openConditions.length ? `Open: ${openConditions.map((c) => c.text).join("; ")}` : `${conditions.length} condition(s) satisfied`) : "No conditions",
    },
  ];
}

/** Structured approval conditions recorded on the loan (none when absent). */
function approvalConditions(loan: Loan): { text: string; satisfied: boolean }[] {
  return loan.conditions ?? [];
}

export function disburse(ctx: Ctx, loanId: string, input: DisbursementInput): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "disbursements.execute", "DISBURSEMENT", "Loan", loan.id, loan.ref);
  if (loan.status !== "APPROVED") block(ctx, "DISBURSEMENT", "Loan", loan.id, loan.ref, `Only "Approved" loans can be disbursed (current status: ${loan.status}).`);
  const failing = disbursementReadiness(ctx.db, loan).filter((c) => !c.ok);
  if (failing.length) block(ctx, "DISBURSEMENT", "Loan", loan.id, loan.ref, `Disbursement checks not satisfied: ${failing.map((f) => f.label).join(", ")}.`);
  if (!input.reference.trim()) throw new DomainError("Disbursement transaction reference is required.");
  requireActiveLookupCode(ctx.db.config, "disbursementChannels", input.channel, "disbursement channel");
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
  postDisbursementJournal(ctx, loan, { date: input.date, reference: input.reference, gross, fees, deposit: depositDeducted ? deposit : 0, net: loan.disbursement.net, depositReceived: depositDeducted ? 0 : deposit });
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
  requireActiveLookupCode(ctx.db.config, "paymentMethods", input.method, "payment method");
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
  postRepaymentJournal(ctx, loan, { date: r.date, reference, amount: r.amount, fromDeposit: r.method === ruleText(ctx.db.config, "loans.securityDeposit.applyPaymentMethod"), allocation: a });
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
  // refreshLoan re-derives the status from the restored balances (a reversed payoff re-opens a Closed loan and is audited).
  refreshLoan(ctx, loan);
  postReversalJournal(ctx, loan, r.reference, today(ctx.db), reason);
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
      postPenaltyJournal(ctx, loan, asOf, amount, st.no);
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
    const next = paidSince >= p.amount || (pos && pos.overdueAmount === 0 && paidSince > 0) ? "KEPT" : today(ctx.db) > p.promiseDate ? "BROKEN" : "OPEN";
    if (next === "OPEN") continue;
    p.status = next;
    audit(ctx, { action: `PTP_${next}`, entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Promise-to-Pay ${formatMoney(ctx.db.config, p.amount)} due ${p.promiseDate} marked ${next === "KEPT" ? "Kept" : "Broken"}`, changes: [{ field: "promiseStatus", before: "OPEN", after: next }] });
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

/** Escalates an overdue loan to a configured escalation level (collections hand-off, PRD §2.3 Collections Officer). */
export function escalateLoan(ctx: Ctx, loanId: string, input: { level: string; reason: string }): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "collections.manage", "LOAN_ESCALATE", "Loan", loan.id, loan.ref);
  if (!isServicing(loan)) block(ctx, "LOAN_ESCALATE", "Loan", loan.id, loan.ref, `Only loans in servicing can be escalated (current status: ${loan.status}).`);
  const level = requireActiveLookupCode(ctx.db.config, "escalationLevels", input.level, "escalation level");
  const reason = requireReason(ctx, input.reason, "escalation");
  const before = loan.escalations?.[0]?.level;
  (loan.escalations ??= []).unshift({ id: newId(ctx.db, "esc"), level, reason, at: ctx.now, by: ctx.actor.name });
  const label = lookupLabel(ctx.db.config, "escalationLevels", level);
  audit(ctx, { action: "LOAN_ESCALATED", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Escalated to ${label}`, reason, changes: [{ field: "escalation", before: before ? lookupLabel(ctx.db.config, "escalationLevels", before) : "", after: label }] });
  return { message: `${loan.ref} escalated to ${label}.` };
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
  postWaiverJournal(ctx, loan, today(ctx.db), amount, reason);
  audit(ctx, { action: "PENALTY_WAIVED", entityType: "Loan", entityId: loan.id, entityLabel: loan.ref, summary: `Waived ${formatMoney(ctx.db.config, amount)} in late penalties`, reason });
  return { message: `Penalty waiver of ${formatMoney(ctx.db.config, amount)} applied.` };
}

export type RestructureInput = { tenure: number; annualRate: number; capitalizeArrears: boolean; reason: string };

export function restructureLoan(ctx: Ctx, loanId: string, input: RestructureInput): CommandResult {
  const loan = getLoan(ctx.db, loanId);
  guard(ctx, "loans.restructure", "RESTRUCTURE", "Loan", loan.id, loan.ref);
  if (!isServicing(loan)) block(ctx, "RESTRUCTURE", "Loan", loan.id, loan.ref, "Only active, in-arrears or delinquent loans can be restructured.");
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
  const installments = buildSchedule(ctx.db.config, { principal, tenure: input.tenure, startDate, terms: { ...terms, fees: [] }, skipFirstRepaymentGrace: true });
  const version = prior.version + 1;
  postRestructureJournal(ctx, loan, startDate, { capitalize: input.capitalizeArrears, interest: pos.interestOutstanding, fee: pos.feeOutstanding, penalty: pos.penaltyOutstanding, reason: input.reason });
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
  postWriteOffJournal(ctx, loan, today(ctx.db), pos.principalOutstanding, pos.penaltyOutstanding, reason);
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
    // SLA from the action's workflow definition when there is one, else the configured default.
    const slaHours = ctx.db.config.workflows.find((w) => w.action === req.action)?.steps[0]?.slaHours ?? ruleNumber(ctx.db.config, "workflow.defaultSlaHours");
    req.steps = [{ id: "legacy", name: "Checker approval", status: "current", mode: "any", approverRoles: ctx.db.roles.filter((r) => r.permissions.includes("approvals.decide")).map((r) => r.id), slaHours, decisions: [], startedAt: req.createdAt }];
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

// -- Dual control (PRD 3.3) and effective dating (PRD 3.1) ---------------------------

/** A configuration change as queued for approval under the CONFIG_CHANGE workflow (replayed by its applier). */
type ConfigChange =
  | { kind: "settings"; patch: Partial<SystemSettings> }
  | { kind: "rule"; key: string; value: BusinessRuleValue; effectiveFrom?: IsoDate }
  | { kind: "lookup"; category: LookupCategory; item: LookupItem }
  | { kind: "agingBuckets"; buckets: AgingBucket[] }
  | { kind: "workflowEnabled"; action: WorkflowAction; enabled: boolean }
  | { kind: "workflow"; def: WorkflowDefinition }
  | { kind: "kyc"; req: KycRequirement }
  | { kind: "bureau"; profile: BureauProfile }
  | { kind: "role"; role: Role }
  | { kind: "notificationTemplate"; template: NotificationTemplate }
  | { kind: "whatsappTemplate"; template: WhatsAppTemplate }
  | { kind: "product"; product: LoanProduct };

/**
 * Routes a configuration change to a second authorised user when the CONFIG_CHANGE workflow is enabled.
 * Returns the pending result, or null when the change should be applied now.
 */
function governedChange(ctx: Ctx, change: ConfigChange, entityType: string, entityId: string, entityLabel: string, summary: string): CommandResult | null {
  if (!workflowEnabled(ctx.db, "CONFIG_CHANGE")) return null;
  const req = queueRequest(ctx, { action: "CONFIG_CHANGE", entityType, entityId, entityLabel, summary, payload: { ...change }, context: {} });
  return req ? { message: `${summary}: submitted for approval.`, pending: true } : null;
}

requestAppliers.CONFIG_CHANGE = (ctx, req) => {
  const c = req.payload as unknown as ConfigChange;
  switch (c.kind) {
    case "settings":
      return applySettings(ctx, c.patch);
    case "rule":
      return applyRule(ctx, c.key, c.value, c.effectiveFrom);
    case "lookup":
      return applyLookup(ctx, c.category, c.item);
    case "agingBuckets":
      return applyAgingBuckets(ctx, c.buckets);
    case "workflowEnabled":
      return applyWorkflowEnabled(ctx, c.action, c.enabled);
    case "workflow":
      return applyWorkflow(ctx, c.def);
    case "kyc":
      return applyKycRequirement(ctx, c.req);
    case "bureau":
      return applyBureauProfile(ctx, c.profile);
    case "role":
      return applyRole(ctx, c.role);
    case "notificationTemplate":
      return applyNotificationTemplate(ctx, c.template);
    case "whatsappTemplate":
      return applyWhatsAppTemplate(ctx, c.template);
    case "product": {
      // Re-validated at approval time: configuration may have changed since the request was made.
      const errors = validateProduct(ctx.db.config, c.product);
      if (errors.length) throw new DomainError(errors.join(" "));
      return applyProductSave(ctx, getProduct(ctx.db, c.product.id), c.product);
    }
  }
};

/** Whether a lookup item may be offered or accepted: active and already effective on the business date (PRD 3.1). */
export function isLookupEffective(config: Config, item: LookupItem): boolean {
  return item.status === "ACTIVE" && (!item.effectiveFrom || item.effectiveFrom <= config.settings.businessDate);
}

/** Whether `code` is an available (active, effective) item of a lookup list. */
export function lookupAvailable(config: Config, category: LookupCategory, code: string | undefined): boolean {
  const item = config.lookups[category].find((l) => l.code === code);
  return !!item && isLookupEffective(config, item);
}

/** Applies product versions and rule values whose effective date has been reached. Runs when the business date moves. */
export function applyScheduledConfig(ctx: Ctx) {
  const on = today(ctx.db);
  for (const rule of ctx.db.config.rules) {
    if (rule.scheduled && rule.scheduled.effectiveFrom <= on) applyRule(ctx, rule.key, rule.scheduled.value, rule.scheduled.effectiveFrom);
  }
  for (const product of ctx.db.products) {
    if (product.scheduled && product.scheduled.product.effectiveFrom <= on) applyProductSave(ctx, product, product.scheduled.product as LoanProduct);
  }
}

export function updateSettings(ctx: Ctx, patch: Partial<SystemSettings>): CommandResult {
  guard(ctx, "config.manage", "CONFIG_CHANGE", "Configuration", "settings");
  return governedChange(ctx, { kind: "settings", patch }, "Configuration", "settings", "System parameters", "Change system parameters") ?? applySettings(ctx, patch);
}

function applySettings(ctx: Ctx, patch: Partial<SystemSettings>): CommandResult {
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
  applyScheduledConfig(ctx);
  expireKycDocuments(ctx);
  return evaluateDelinquency(ctx, { system: true });
}

export function upsertLookup(ctx: Ctx, category: LookupCategory, item: LookupItem): CommandResult {
  guard(ctx, "config.manage", "CONFIG_CHANGE", "Configuration", category);
  if (!item.code.trim() || !item.label.trim()) throw new DomainError("Code and label are required.");
  return governedChange(ctx, { kind: "lookup", category, item }, "Configuration", `${category}:${item.code}`, `${category} "${item.code}"`, `Save ${category} "${item.code}"`) ?? applyLookup(ctx, category, item);
}

function applyLookup(ctx: Ctx, category: LookupCategory, item: LookupItem): CommandResult {
  const list = ctx.db.config.lookups[category];
  const idx = list.findIndex((l) => l.code === item.code);
  if (idx >= 0) {
    const before = list[idx];
    list[idx] = item;
    configAudit(ctx, category, `Updated ${category} "${item.code}"`, diffAll(before, item));
  } else {
    list.push(item);
    configAudit(ctx, category, `Added ${category} "${item.code}" (${item.label})`, diffAll({}, item));
  }
  return { message: "Saved." };
}

function validateAgingBuckets(buckets: AgingBucket[]): AgingBucket[] {
  const sorted = [...buckets].sort((a, b) => a.minDpd - b.minDpd);
  for (let i = 0; i < sorted.length; i++) {
    const b = sorted[i];
    if (b.maxDpd !== null && b.maxDpd < b.minDpd) throw new DomainError(`Bucket "${b.label}" upper bound is below its lower bound.`);
    const next = sorted[i + 1];
    if (next && (b.maxDpd === null || next.minDpd !== b.maxDpd + 1)) throw new DomainError(`Buckets must be contiguous: "${b.label}" and "${next.label}" overlap or leave a gap.`);
  }
  if (sorted[0]?.minDpd !== 0) throw new DomainError("The first bucket must start at 0 DPD.");
  if (sorted[sorted.length - 1]?.maxDpd !== null) throw new DomainError("The last bucket must be open-ended.");
  return sorted;
}

export function saveAgingBuckets(ctx: Ctx, buckets: AgingBucket[]): CommandResult {
  guard(ctx, "config.manage", "CONFIG_CHANGE", "Configuration", "agingBuckets");
  validateAgingBuckets(buckets);
  return governedChange(ctx, { kind: "agingBuckets", buckets }, "Configuration", "agingBuckets", "Aging buckets", "Change aging buckets") ?? applyAgingBuckets(ctx, buckets);
}

function applyAgingBuckets(ctx: Ctx, buckets: AgingBucket[]): CommandResult {
  const sorted = validateAgingBuckets(buckets);
  const before = ctx.db.config.agingBuckets;
  ctx.db.config.agingBuckets = sorted;
  configAudit(ctx, "agingBuckets", `Aging buckets updated (${sorted.map((b) => b.label).join(", ")})`, diff({ buckets: before }, { buckets: sorted }, ["buckets"]));
  return { message: "Aging buckets saved." };
}

/** Enables / disables the approval workflow for an operation type. Turning one off weakens control, so it needs approval. */
export function setWorkflowEnabled(ctx: Ctx, action: WorkflowAction, enabled: boolean): CommandResult {
  guard(ctx, "workflows.manage", "CONFIG_CHANGE", "Configuration", "workflows");
  const w = ctx.db.config.workflows.find((x) => x.action === action);
  if (!w) throw new DomainError("Unknown workflow.");
  if (!enabled && w.enabled) {
    const pending = governedChange(ctx, { kind: "workflowEnabled", action, enabled }, "Configuration", `workflow:${action}`, w.name, `Disable approval workflow "${w.name}"`);
    if (pending) return pending;
  }
  return applyWorkflowEnabled(ctx, action, enabled);
}

function applyWorkflowEnabled(ctx: Ctx, action: WorkflowAction, enabled: boolean): CommandResult {
  const w = ctx.db.config.workflows.find((x) => x.action === action);
  if (!w) throw new DomainError("Unknown workflow.");
  const before = w.enabled;
  w.enabled = enabled;
  w.updatedAt = ctx.now;
  configAudit(ctx, "workflows", `Approval workflow "${w.name}" ${enabled ? "enabled" : "disabled"}`, [{ field: action, before: String(before), after: String(enabled) }]);
  return { message: `${w.name} ${enabled ? "enabled" : "disabled"}.` };
}

/** @deprecated use setWorkflowEnabled */
export const setMakerChecker = setWorkflowEnabled;

/** Saves a workflow definition (steps, approver roles, SLAs, conditions). Running requests keep their snapshot. */
export function saveWorkflow(ctx: Ctx, def: WorkflowDefinition): CommandResult {
  guard(ctx, "workflows.manage", "CONFIG_CHANGE", "Configuration", "workflows");
  const errors = validateWorkflow(def, ctx.db.roles.map((r) => r.id));
  if (errors.length) throw new DomainError(errors.join(" "));
  // Any edit can weaken control (fewer steps, wider roles, disabling), so definitions follow dual control too.
  return governedChange(ctx, { kind: "workflow", def }, "Configuration", `workflow:${def.action}`, def.name, `Change approval workflow "${def.name}"`) ?? applyWorkflow(ctx, def);
}

function applyWorkflow(ctx: Ctx, def: WorkflowDefinition): CommandResult {
  const errors = validateWorkflow(def, ctx.db.roles.map((r) => r.id));
  if (errors.length) throw new DomainError(errors.join(" "));
  const list = ctx.db.config.workflows;
  const idx = list.findIndex((w) => w.id === def.id);
  const before = idx >= 0 ? list[idx] : undefined;
  const version = before ? before.version + 1 : 1;
  const next = { ...def, version, updatedAt: ctx.now };
  if (idx >= 0) list[idx] = next;
  else list.push(next);
  configAudit(ctx, "workflows", `Approval workflow "${def.name}" saved as version ${version}: ${def.steps.map((s) => s.name).join(" → ")}`, diffAll(before ?? {}, next, ["version", "updatedAt"]));
  return { message: `${def.name} saved (version ${version}).` };
}

function validateRuleValue(rule: BusinessRule, value: BusinessRuleValue) {
  if (value === null && rule.type !== "number" && rule.type !== "money") throw new DomainError("A value is required.");
  if ((rule.type === "number" || rule.type === "percent" || rule.type === "money") && value !== null) {
    if (typeof value !== "number" || Number.isNaN(value)) throw new DomainError("Enter a valid number.");
    if (rule.min !== undefined && value < rule.min) throw new DomainError(`Minimum value is ${rule.min}.`);
    if (rule.max !== undefined && value > rule.max) throw new DomainError(`Maximum value is ${rule.max}.`);
  }
  if (rule.type === "enum" && !rule.options?.some((o) => o.value === value)) throw new DomainError("Select one of the allowed options.");
}

function getRule(db: Db, key: string): BusinessRule {
  const rule = db.config.rules.find((r) => r.key === key);
  if (!rule) throw new DomainError(`Unknown business rule "${key}".`);
  return rule;
}

/** Updates a business rule value, now or from a later business date (`effectiveFrom`, PRD 3.1). */
export function setRule(ctx: Ctx, key: string, value: BusinessRuleValue, effectiveFrom?: IsoDate): CommandResult {
  guard(ctx, "rules.manage", "CONFIG_CHANGE", "Configuration", key);
  const rule = getRule(ctx.db, key);
  validateRuleValue(rule, value);
  return governedChange(ctx, { kind: "rule", key, value, effectiveFrom }, "Configuration", `rule:${key}`, rule.label, `Change business rule "${rule.label}"`) ?? applyRule(ctx, key, value, effectiveFrom);
}

function applyRule(ctx: Ctx, key: string, value: BusinessRuleValue, effectiveFrom?: IsoDate): CommandResult {
  const rule = getRule(ctx.db, key);
  validateRuleValue(rule, value);
  const before = JSON.stringify(rule.value);
  if (effectiveFrom && effectiveFrom > today(ctx.db)) {
    rule.scheduled = { value, effectiveFrom, requestedBy: ctx.actor.name, requestedAt: ctx.now };
    configAudit(ctx, key, `Business rule "${rule.label}" change scheduled for ${effectiveFrom}`, [{ field: key, before, after: JSON.stringify(value) }]);
    return { message: `${rule.label} will change on ${effectiveFrom}.` };
  }
  rule.value = value;
  rule.effectiveFrom = effectiveFrom ?? today(ctx.db);
  rule.changedBy = ctx.actor.name;
  rule.changedAt = ctx.now;
  delete rule.scheduled;
  configAudit(ctx, key, `Business rule "${rule.label}" changed`, [{ field: key, before, after: JSON.stringify(value) }]);
  return { message: `${rule.label} updated.` };
}

type BusinessRuleValue = BusinessRule["value"];

export function saveKycRequirement(ctx: Ctx, req: KycRequirement): CommandResult {
  guard(ctx, "config.manage", "CONFIG_CHANGE", "Configuration", "kycRequirements");
  return governedChange(ctx, { kind: "kyc", req }, "Configuration", `kyc:${req.borrowerType}`, req.borrowerType, `Change KYC requirements for ${req.borrowerType}`) ?? applyKycRequirement(ctx, req);
}

function applyKycRequirement(ctx: Ctx, req: KycRequirement): CommandResult {
  const list = ctx.db.config.kycRequirements;
  const idx = list.findIndex((k) => k.borrowerType === req.borrowerType);
  const before = idx >= 0 ? list[idx] : undefined;
  if (idx >= 0) list[idx] = req;
  else list.push(req);
  configAudit(ctx, "kycRequirements", `KYC requirements for ${req.borrowerType}: ${req.documentTypes.join(", ") || "none"}`, diffAll(before ?? {}, req));
  return { message: "KYC requirements saved." };
}

/** Saves the message for one notification event, channel and audience (TD-005). */
export function saveNotificationTemplate(ctx: Ctx, template: NotificationTemplate): CommandResult {
  guard(ctx, "config.manage", "CONFIG_CHANGE", "Configuration", "notificationTemplates");
  const def = notificationEvent(template.event);
  if (!def) throw new DomainError(`Unknown notification event "${template.event}".`);
  if (!def.audiences.includes(template.audience)) throw new DomainError(`"${def.label}" is not sent to ${template.audience.toLowerCase()} recipients.`);
  if (!template.body.trim()) throw new DomainError("Message text is required.");
  if (template.channel !== "SMS" && !template.subject.trim()) throw new DomainError(template.channel === "EMAIL" ? "An e-mail subject is required." : "An in-app headline is required.");
  if (template.channel === "IN_APP" && template.audience !== "STAFF") throw new DomainError("In-app messages are for staff only.");
  const unknown = [...`${template.subject} ${template.body}`.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).filter((k) => !def.placeholders.includes(k));
  if (unknown.length) throw new DomainError(`Unknown placeholder(s) for this event: ${[...new Set(unknown)].join(", ")}.`);
  const label = `${def.label} (${template.channel.toLowerCase()}, ${template.audience.toLowerCase()})`;
  return governedChange(ctx, { kind: "notificationTemplate", template }, "Configuration", `notification:${template.event}:${template.channel}:${template.audience}`, label, `Change notification "${label}"`) ?? applyNotificationTemplate(ctx, template);
}

function applyNotificationTemplate(ctx: Ctx, template: NotificationTemplate): CommandResult {
  const list = (ctx.db.config.notificationTemplates ??= []);
  const idx = list.findIndex((t) => t.event === template.event && t.channel === template.channel && t.audience === template.audience);
  const before = idx >= 0 ? list[idx] : undefined;
  if (idx >= 0) list[idx] = template;
  else list.push(template);
  configAudit(ctx, "notificationTemplates", `Notification "${template.event}" (${template.channel}, ${template.audience}) ${template.enabled ? "saved" : "disabled"}`, diffAll(before ?? {}, template));
  return { message: "Notification template saved." };
}

/** Pre-filled WhatsApp message for one outreach context; placeholders must belong to the context. */
export function saveWhatsAppTemplate(ctx: Ctx, template: WhatsAppTemplate): CommandResult {
  guard(ctx, "config.manage", "CONFIG_CHANGE", "Configuration", "whatsappTemplates");
  const def = whatsappContext(template.context);
  if (!def) throw new DomainError(`Unknown WhatsApp context "${template.context}".`);
  if (!template.body.trim()) throw new DomainError("Message text is required.");
  const unknown = [...template.body.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).filter((k) => !def.placeholders.includes(k));
  if (unknown.length) throw new DomainError(`Unknown placeholder(s) for this message: ${[...new Set(unknown)].join(", ")}.`);
  return governedChange(ctx, { kind: "whatsappTemplate", template }, "Configuration", `whatsapp:${template.context}`, `WhatsApp: ${def.label}`, `Change WhatsApp message "${def.label}"`) ?? applyWhatsAppTemplate(ctx, template);
}

function applyWhatsAppTemplate(ctx: Ctx, template: WhatsAppTemplate): CommandResult {
  const list = (ctx.db.config.whatsappTemplates ??= []);
  const idx = list.findIndex((t) => t.context === template.context);
  const before = idx >= 0 ? list[idx] : undefined;
  if (idx >= 0) list[idx] = template;
  else list.push(template);
  configAudit(ctx, "whatsappTemplates", `WhatsApp message "${template.context}" saved`, diffAll(before ?? {}, template));
  return { message: "WhatsApp message saved." };
}

export function saveBureauProfile(ctx: Ctx, profile: BureauProfile): CommandResult {
  guard(ctx, "bureau.configure", "CONFIG_CHANGE", "Configuration", "bureau");
  if (profile.validityDays < 0) throw new DomainError("Report validity window cannot be negative.");
  return governedChange(ctx, { kind: "bureau", profile }, "Configuration", `bureau:${profile.id}`, profile.name, `Change credit bureau profile "${profile.name}"`) ?? applyBureauProfile(ctx, profile);
}

function applyBureauProfile(ctx: Ctx, profile: BureauProfile): CommandResult {
  const list = ctx.db.config.bureauProfiles;
  if (profile.active) list.forEach((p) => (p.active = p.id === profile.id));
  const idx = list.findIndex((p) => p.id === profile.id);
  const before = idx >= 0 ? structuredClone(list[idx]) : undefined;
  if (idx >= 0) list[idx] = profile;
  else list.push(profile);
  configAudit(ctx, "bureau", `Credit bureau profile "${profile.name}" saved`, diffAll(before ?? {}, profile));
  return { message: "Connector profile saved." };
}

export function saveRole(ctx: Ctx, role: Role): CommandResult {
  guard(ctx, "roles.manage", "ROLE_CHANGE", "Role", role.id, role.name);
  return governedChange(ctx, { kind: "role", role }, "Role", role.id, role.name, `Change role ${role.name}`) ?? applyRole(ctx, role);
}

function applyRole(ctx: Ctx, role: Role): CommandResult {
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

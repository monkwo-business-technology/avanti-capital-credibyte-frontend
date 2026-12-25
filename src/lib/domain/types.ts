/**
 * Domain model for the loan management application (PRD §5).
 * All monetary amounts are integers in the currency's minor unit (e.g. kobo) to avoid floating-point drift.
 * All dates are ISO calendar dates (YYYY-MM-DD); timestamps are ISO date-times.
 */

export type Minor = number;
export type IsoDate = string;
export type IsoDateTime = string;

export type RoundingMode = "HALF_UP" | "HALF_EVEN" | "DOWN" | "UP";
export type RecordStatus = "ACTIVE" | "INACTIVE";

// ---------------------------------------------------------------------------
// Configuration (zero hardcoding — PRD §3.1)
// ---------------------------------------------------------------------------

export type SystemSettings = {
  institutionName: string;
  currencyCode: string;
  currencySymbol: string;
  minorUnits: number;
  roundingMode: RoundingMode;
  locale: string;
  /** Business date used for delinquency evaluation and as "today" for postings. */
  businessDate: IsoDate;
  borrowerRefPrefix: string;
  loanRefPrefix: string;
  /** Minimum characters for mandatory reasons (rejection, reversal, write-off …). */
  minReasonLength: number;
};

export type LookupItem = {
  code: string;
  label: string;
  description?: string;
  status: RecordStatus;
  /** Optional numeric/string attributes, e.g. periodsPerYear for repayment frequencies. */
  meta?: Record<string, string | number>;
  effectiveFrom?: IsoDate;
};

export type LookupCategory =
  | "borrowerTypes"
  | "documentTypes"
  | "collateralTypes"
  | "paymentMethods"
  | "disbursementChannels"
  | "collectionChannels"
  | "loanPurposes"
  | "repaymentFrequencies"
  | "interestMethods"
  | "rejectionReasons"
  | "returnReasons"
  | "reversalReasons"
  | "writeOffReasons"
  | "cancellationReasons"
  | "waiverReasons"
  | "riskTiers"
  | "tenorUnits"
  | "investorTypes"
  | "investmentPayoutFrequencies"
  | "liquidationReasons"
  | "expenseCategories"
  | "incomeCategories"
  | "fixedAssetCategories"
  | "placementInstitutions"
  | "ledgerAccounts"
  | "escalationLevels";

export type AgingBucket = {
  code: string;
  label: string;
  minDpd: number;
  /** Inclusive upper bound; null = open ended. */
  maxDpd: number | null;
  tone: "success" | "info" | "warning" | "danger" | "neutral";
};

/** Operation types routed through the approval workflow engine. */
export type WorkflowAction =
  | "LOAN_APPROVAL"
  | "PRODUCT_ACTIVATION"
  | "PENALTY_WAIVER"
  | "WRITE_OFF"
  | "RESTRUCTURE"
  | "DISBURSEMENT"
  | "REPAYMENT_REVERSAL"
  | "CONFIG_CHANGE"
  | "INVESTMENT_BOOKING"
  | "INVESTMENT_LIQUIDATION";

/** @deprecated alias kept for older call sites. */
export type MakerCheckerAction = WorkflowAction;

/** One approval step (shape matches the design system's WorkflowStep). */
export type WorkflowStepDef = {
  id: string;
  name: string;
  approverRoles: string[];
  /** any = one approver from the roles completes the step; all = one approval per listed role (co-sign). */
  mode: "any" | "all";
  slaHours: number;
  /** Optional condition on the request context, e.g. `amount > 500000` (amounts in major currency units). */
  condition?: string;
  adjudicatorRole?: string;
  notify?: string[];
};

export type WorkflowDefinition = {
  id: string;
  action: WorkflowAction;
  name: string;
  description: string;
  enabled: boolean;
  steps: WorkflowStepDef[];
  version: number;
  updatedAt?: IsoDateTime;
};

export type RuleType = "number" | "percent" | "money" | "duration" | "boolean" | "enum" | "text" | "list";

/** A business rule (zero hardcoding): every limit, rate, toggle and policy value the system evaluates. */
export type BusinessRule = {
  key: string;
  label: string;
  description: string;
  group: string;
  type: RuleType;
  /** number / percent (percent units) / money (minor units) / duration ({ amount, unit } minutes) / boolean / enum / text / list. */
  value: number | boolean | string | string[] | { amount: number; unit: string } | null;
  defaultValue: BusinessRule["value"];
  unit?: string;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  source?: string;
  changedBy?: string;
  changedAt?: IsoDateTime;
  /** Business date from which the current value applies (PRD 3.1). */
  effectiveFrom?: IsoDate;
  /** A value approved to take effect on a later business date; applied when the business date reaches it. */
  scheduled?: { value: BusinessRule["value"]; effectiveFrom: IsoDate; requestedBy: string; requestedAt: IsoDateTime };
};

export type Role = {
  id: string;
  name: string;
  description: string;
  permissions: string[];
  /** Maximum principal this role may approve (minor units). null = no approval authority. */
  approvalLimit: Minor | null;
  status: RecordStatus;
};

export type User = {
  id: string;
  name: string;
  email: string;
  roleId: string;
  status: "ACTIVE" | "SUSPENDED" | "INACTIVE";
  phone?: string;
  /** Sign-in methods allowed for this user. Credentials themselves live only in the backend. */
  authProviders?: ("LOCAL" | "MICROSOFT")[];
  /** Short name used on legacy records (e.g. "SEUN" as account officer in the loan sheet). */
  alias?: string;
  /** Set for borrower self-service users: the borrower record this sign-in acts for (PRD §2.3 Borrower). */
  borrowerId?: string;
};

export type ScoreBand = { min: number; max: number; label: string; tone: "success" | "info" | "warning" | "danger" };

export type BureauProfile = {
  id: string;
  name: string;
  active: boolean;
  validityDays: number;
  timeoutMs: number;
  scoreBands: ScoreBand[];
  /** Demo only: the mock connector returns "Unavailable" while this is on. */
  simulateOutage: boolean;
  /** Demo connector only: fixed responses per primary ID (others are derived deterministically). */
  mockResponses: { primaryId: string; score: number; defaults: number; latencyMs?: number }[];
  fieldMappings: Record<string, string>;
  /**
   * HTTP connector only: path appended to the deployment's bureau base URL (BUREAU_HTTP_URL) for this profile's
   * inquiries. Credentials never live in configuration; they come from the environment.
   */
  endpointPath?: string;
};

export type KycRequirement = { borrowerType: string; documentTypes: string[] };

export type Config = {
  settings: SystemSettings;
  lookups: Record<LookupCategory, LookupItem[]>;
  agingBuckets: AgingBucket[];
  workflows: WorkflowDefinition[];
  rules: BusinessRule[];
  kycRequirements: KycRequirement[];
  bureauProfiles: BureauProfile[];
  /** Message templates per notification event, channel and audience (TD-005). Optional for older databases. */
  notificationTemplates?: NotificationTemplate[];
  /** Pre-filled WhatsApp messages per outreach context (officer clicks a wa.me link). Optional for older databases. */
  whatsappTemplates?: WhatsAppTemplate[];
};

/**
 * EMAIL and SMS go to the borrower or staff member through the outbox; IN_APP is stored for a staff user and shown
 * in the application's notification inbox (bell).
 */
export type NotificationChannel = "EMAIL" | "SMS" | "IN_APP";

/** Pre-filled text of a WhatsApp chat an officer opens from the app, for one context (see whatsapp.ts). */
export type WhatsAppTemplate = { context: string; body: string };
export type NotificationAudience = "BORROWER" | "STAFF";

/** Configurable message for one notification event; `{{placeholder}}` values are filled in when the event occurs. */
export type NotificationTemplate = {
  event: string;
  channel: NotificationChannel;
  audience: NotificationAudience;
  enabled: boolean;
  subject: string;
  body: string;
};

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

export type FeeRule = {
  code: string;
  label: string;
  type: "FLAT" | "PERCENT";
  /** FLAT: minor units; PERCENT: percent of principal. */
  value: number;
  timing: "UPFRONT" | "AMORTIZED";
};

export type PenaltyRule = {
  type: "FLAT" | "PERCENT_OF_OVERDUE";
  /** FLAT: minor units; PERCENT_OF_OVERDUE: percent of the installment's overdue amount. */
  value: number;
};

export type WaterfallComponent = "PENALTY" | "FEE" | "INTEREST" | "PRINCIPAL";

export type EligibilityRules = {
  minAge: number | null;
  maxAge: number | null;
  minMonthlyIncome: Minor | null;
  maxActiveLoans: number | null;
  /** Percent of monthly income. */
  maxDebtToIncome: number | null;
  collateralRequiredAbove: Minor | null;
  bureauCheckRequired: boolean;
  minBureauScore: number | null;
  maxBureauDefaults: number | null;
  automatedOnSubmit: boolean;
  /** Also run automated eligibility when the application moves to Under Review (PRD 4.2.2). */
  automatedOnReview?: boolean;
  /** Business borrowers: minimum years since `operatingSince` (PRD 3.1.3 operating tenure). */
  minOperatingYears?: number | null;
  /** Maximum total exposure (existing outstanding principal + this loan), minor units. */
  maxExposure?: Minor | null;
  /** Product override of the connector's report validity window (days); null = use the bureau profile. */
  bureauValidityDays?: number | null;
  /** Lowest acceptable bureau score band (label of a configured score band); null = no band rule. */
  minRiskBand?: string | null;
  /** Verified collateral must cover this percent of the principal; null = any verified collateral. */
  collateralCoverageRatio?: number | null;
  /** Counted collateral must have a registered lien. */
  collateralLienRequired?: boolean;
  /** Loan-specific document types (documentTypes lookup) that must be verified on the application. */
  requiredLoanDocuments?: string[];
};

export type ProductTerms = {
  currency: string;
  frequency: string;
  interestMethod: string;
  annualRate: number;
  /** Late-payment grace: days after a due date before an installment counts as overdue (PRD 3.1.2). */
  gracePeriodDays: number;
  /** First-repayment grace (moratorium): days added before the first installment period starts (PRD 3.1.1). */
  firstRepaymentGraceDays?: number;
  /** Unit of `tenure` (tenorUnits lookup); unset = tenure counts installments. */
  tenureUnit?: string;
  fees: FeeRule[];
  penalty: PenaltyRule;
  waterfall: WaterfallComponent[];
};

export type ProductStatus = "DRAFT" | "PENDING_ACTIVATION" | "ACTIVE" | "INACTIVE";

export type LoanProduct = ProductTerms & {
  id: string;
  code: string;
  name: string;
  description: string;
  borrowerType: string;
  principalMin: Minor;
  principalMax: Minor;
  tenureMin: number;
  tenureMax: number;
  eligibility: EligibilityRules;
  /** Negotiable rate band (percent p.a.); null = the product rate is fixed. */
  annualRateMin?: number | null;
  annualRateMax?: number | null;
  /** Refundable security deposit held against each loan, percent of principal; null = none. */
  securityDepositPercent?: number | null;
  status: ProductStatus;
  version: number;
  effectiveFrom: IsoDate;
  updatedAt: IsoDateTime;
  /** Next version, saved with a future effectiveFrom: new applications use it from that business date (PRD 3.1). */
  scheduled?: { product: Omit<LoanProduct, "scheduled">; requestedBy: string; requestedAt: IsoDateTime };
};

// ---------------------------------------------------------------------------
// Borrowers
// ---------------------------------------------------------------------------

export type KycStatus = "PENDING" | "VERIFIED" | "REJECTED" | "EXPIRED";
export type DocumentStatus = "PENDING" | "VERIFIED" | "REJECTED" | "EXPIRED";

export type BorrowerDocument = {
  id: string;
  typeCode: string;
  fileName: string;
  size: number;
  status: DocumentStatus;
  uploadedAt: IsoDateTime;
  uploadedBy: string;
  uploadedById?: string;
  verifiedBy?: string;
  verifiedAt?: IsoDateTime;
  note?: string;
  /** Document validity end; once the business date passes it the document becomes Expired. */
  expiresOn?: IsoDate;
  /** Stored file (set by the API when the file itself was uploaded; absent for metadata-only records). */
  storageKey?: string;
  contentType?: string;
  sha256?: string;
};

export type Borrower = {
  id: string;
  ref: string;
  type: string;
  name: string;
  primaryId: string;
  dateOfBirth?: IsoDate;
  /** Business borrowers: date of incorporation / start of trading (operating tenure rule). */
  operatingSince?: IsoDate;
  phone: string;
  /** WhatsApp number for officer outreach (opens the installed WhatsApp app); may differ from `phone`. */
  whatsappNumber?: string;
  email: string;
  address: string;
  employer?: string;
  monthlyIncome: Minor;
  monthlyObligations: Minor;
  kycStatus: KycStatus;
  /** Effective risk tier: the manual override when set, otherwise computed from the riskTiers lookup (PRD 2.2.1). */
  riskTier?: string;
  /** How the effective tier was set; a manual override needs a reason and is audited. */
  riskTierBasis?: string;
  riskTierOverride?: { tier: string; reason: string; by: string; at: IsoDateTime };
  accountOfficerId?: string;
  status: "ACTIVE" | "INACTIVE";
  documents: BorrowerDocument[];
  createdAt: IsoDateTime;
  createdBy: string;
};

// ---------------------------------------------------------------------------
// Credit bureau
// ---------------------------------------------------------------------------

export type BureauReport = {
  id: string;
  borrowerId: string;
  loanId?: string;
  profileId: string;
  bureauName: string;
  trigger: "AUTOMATED" | "MANUAL";
  initiatedBy: string;
  inquiredAt: IsoDateTime;
  status: "SUCCESS" | "UNAVAILABLE" | "ERROR";
  bureauRef?: string;
  score?: number;
  externalDebt?: Minor;
  externalMonthlyObligation?: Minor;
  defaults?: number;
  delinquencies?: number;
  accounts?: number;
  /** Score band (configured on the profile) the score falls in. */
  riskBand?: string;
  /** Connector response time; above the profile timeout the inquiry is recorded as Unavailable. */
  latencyMs?: number;
  /** Structured summary read through the profile's field mappings. */
  summary?: Record<string, string | number>;
  /** Raw connector response (JSON text). */
  raw?: string;
  /** Unavailable inquiries: id of the retry that superseded this one. */
  retriedBy?: string;
};

/** Condition attached to an approval, to be satisfied before disbursement (PRD 4.3.1). */
export type ApprovalCondition = { id: string; text: string; satisfied: boolean; satisfiedBy?: string; satisfiedAt?: IsoDateTime; note?: string };

// ---------------------------------------------------------------------------
// Loans (application + loan are one record — PRD §5)
// ---------------------------------------------------------------------------

export type LoanStatus =
  | "DRAFT"
  | "SUBMITTED"
  | "UNDER_REVIEW"
  | "RETURNED"
  | "APPROVED"
  | "REJECTED"
  | "CANCELLED"
  | "ACTIVE"
  /** Past due but below the configured delinquency DPD threshold (rule loans.delinquency.minDpd). */
  | "IN_ARREARS"
  | "DELINQUENT"
  | "RESTRUCTURED"
  | "CLOSED"
  | "WRITTEN_OFF";

export type RuleOutcome = "PASSED" | "FLAGGED" | "FAILED";

export type EligibilityResult = {
  rule: string;
  label: string;
  outcome: RuleOutcome;
  detail: string;
};

export type EligibilityEvaluation = {
  trigger: "AUTOMATED" | "MANUAL";
  ranAt: IsoDateTime;
  ranBy: string;
  bureauReportId?: string;
  results: EligibilityResult[];
  overall: RuleOutcome;
};

export type ManualSignOff = {
  by: string;
  at: IsoDateTime;
  outcome: RuleOutcome;
  override: boolean;
  notes: string;
};

export type Collateral = {
  id: string;
  typeCode: string;
  description: string;
  valuation: Minor;
  lienStatus: "NONE" | "REGISTERED" | "PENDING";
  verification: "PENDING" | "VERIFIED" | "REJECTED";
};

export type InstallmentStatus = "PENDING" | "PARTIALLY_PAID" | "PAID" | "OVERDUE";

/** Installment "due" components; paid amounts are derived by replaying repayments. */
export type InstallmentPlan = {
  no: number;
  dueDate: IsoDate;
  openingBalance: Minor;
  principal: Minor;
  interest: Minor;
  fee: Minor;
  closingBalance: Minor;
  penalty: Minor;
  penaltyAssessedOn?: IsoDate;
  penaltyWaived: Minor;
};

export type Schedule = {
  version: number;
  createdAt: IsoDateTime;
  reason: string;
  startDate: IsoDate;
  principal: Minor;
  annualRate: number;
  tenure: number;
  installments: InstallmentPlan[];
};

export type Allocation = { penalty: Minor; fee: Minor; interest: Minor; principal: Minor; advance: Minor };

export type Repayment = {
  id: string;
  reference: string;
  date: IsoDate;
  amount: Minor;
  method: string;
  kind: "REGULAR" | "PAYOFF";
  scheduleVersion: number;
  status: "POSTED" | "REVERSED";
  allocation: Allocation;
  postedBy: string;
  postedAt: IsoDateTime;
  reversal?: { by: string; at: IsoDateTime; reason: string };
};

/**
 * A repayment the borrower initiated in the self-service portal. It never posts by itself: operations confirms it
 * (posting a Repayment through the normal waterfall) or rejects it with a reason.
 */
export type PaymentInstruction = {
  id: string;
  reference: string;
  date: IsoDate;
  amount: Minor;
  method: string;
  status: "PENDING" | "CONFIRMED" | "REJECTED";
  initiatedBy: string;
  initiatedById: string;
  initiatedAt: IsoDateTime;
  decidedBy?: string;
  decidedAt?: IsoDateTime;
  /** Set when confirmed: the posted repayment. */
  repaymentId?: string;
  rejectionReason?: string;
};

export type CollectionActivity = {
  id: string;
  channel: string;
  notes: string;
  at: IsoDateTime;
  by: string;
  nextFollowUp?: IsoDate;
};

export type PromiseToPay = {
  id: string;
  amount: Minor;
  promiseDate: IsoDate;
  status: "OPEN" | "KEPT" | "BROKEN";
  createdAt: IsoDateTime;
  createdBy: string;
};

/** Collections escalation of a loan (level from the escalationLevels lookup). */
export type Escalation = {
  id: string;
  level: string;
  reason: string;
  at: IsoDateTime;
  by: string;
};

/** One side of a journal entry; `account` is a code from the ledgerAccounts lookup (chart of accounts). */
export type JournalLine = { account: string; debit: Minor; credit: Minor };

/** Balanced double-entry posting on a loan's ledger (debits = credits). */
export type JournalEntry = {
  id: string;
  date: IsoDate;
  type: "DISBURSEMENT" | "REPAYMENT" | "REPAYMENT_REVERSAL" | "PENALTY_ASSESSED" | "PENALTY_WAIVER" | "WRITE_OFF" | "OPENING_BALANCE" | "ALLOCATION_ADJUSTMENT" | "RESTRUCTURE" | "SECURITY_DEPOSIT_REFUND";
  reference?: string;
  memo: string;
  lines: JournalLine[];
  postedBy: string;
  postedAt: IsoDateTime;
};

export type Loan = {
  id: string;
  ref: string;
  borrowerId: string;
  productId: string;
  productCode: string;
  productName: string;
  /** Terms contracted when the application was created — later product edits don't change them. */
  terms: ProductTerms;
  requestedAmount: Minor;
  approvedAmount?: Minor;
  tenure: number;
  purpose: string;
  status: LoanStatus;
  automatedEligibility?: EligibilityEvaluation;
  manualEligibility?: EligibilityEvaluation;
  signOff?: ManualSignOff;
  bureauReportId?: string;
  collateral: Collateral[];
  documents: BorrowerDocument[];
  decision?: { by: string; at: IsoDateTime; outcome: "APPROVED" | "REJECTED" | "RETURNED"; reason?: string; notes?: string; conditions?: string };
  /** Structured approval conditions (one per line of the decision's conditions). */
  conditions?: ApprovalCondition[];
  disbursement?: { date: IsoDate; channel: string; accountRef: string; reference: string; gross: Minor; fees: Minor; net: Minor; by: string; at: IsoDateTime };
  cancellation?: { by: string; at: IsoDateTime; reason: string };
  writeOff?: { by: string; at: IsoDateTime; reason: string; principal: Minor; interest: Minor; penalty: Minor };
  schedules: Schedule[];
  repayments: Repayment[];
  collections: CollectionActivity[];
  promises: PromiseToPay[];
  /** Repayments initiated by the borrower in the self-service portal, awaiting confirmation by operations. */
  paymentInstructions?: PaymentInstruction[];
  /** Collections escalations, latest first. */
  escalations?: Escalation[];
  /** Repayment reminders sent to the borrower (manual or automatic), latest first. */
  reminders?: RepaymentReminder[];
  /** Loan ledger: balanced journal entries for disbursement, repayments, reversals, waivers and write-off. */
  journal?: JournalEntry[];
  createdAt: IsoDateTime;
  createdBy: string;
  createdById?: string;
  submittedAt?: IsoDateTime;
  closedAt?: IsoDateTime;
  accountOfficerId?: string;
  securityDeposit?: { amount: Minor; status: "HELD" | "REFUNDED" | "APPLIED"; heldSince: IsoDate; settledAt?: IsoDateTime; settledBy?: string };
  /** Present on loans brought in from a legacy register (opening position at cut-over). */
  migration?: LoanMigration;
};

/**
 * One repayment reminder for one installment. `daysToDue` is days from the business date to the due date (negative
 * when overdue). Automatic reminders are sent at most once per installment per business date.
 */
export type RepaymentReminder = {
  id: string;
  installmentNo: number;
  dueDate: IsoDate;
  /** Business date the reminder was sent on. */
  date: IsoDate;
  daysToDue: number;
  amountDue: Minor;
  channels: NotificationChannel[];
  trigger: "MANUAL" | "AUTOMATIC";
  at: IsoDateTime;
  by: string;
};

export type LoanMigration = {
  source: string;
  sourceRow: string;
  cutoverDate: IsoDate;
  sourceStatus: string;
  sourcePrincipalBalance: Minor;
  sourceLoanBalance: Minor;
  sourceInterestAmount: Minor;
  sourceInstalment: Minor;
  sourceMaturityDate: IsoDate;
  sourceLoanDate: string;
  openingInterestReceivable: Minor;
  instalmentsPaid: number;
  /** Account officer as written on the register (kept when no user matches it yet). */
  accountOfficerName?: string;
  /** Data-quality findings raised during import, for the customer to confirm. */
  exceptions: string[];
  importedBy: string;
  importedAt: IsoDateTime;
};

// ---------------------------------------------------------------------------
// Investments (investor funding — liabilities)
// ---------------------------------------------------------------------------

export type Investor = {
  id: string;
  ref: string;
  type: string;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  accountOfficerId?: string;
  bankAccount?: string;
  status: "ACTIVE" | "INACTIVE";
  createdAt: IsoDateTime;
  createdBy: string;
};

export type InvestmentStatus = "PENDING_APPROVAL" | "ACTIVE" | "MATURED" | "LIQUIDATED" | "ROLLED_OVER" | "REJECTED";

export type InvestmentPayout = {
  no: number;
  dueDate: IsoDate;
  interest: Minor;
  principal: Minor;
  paidAt?: IsoDate;
  reference?: string;
  paidBy?: string;
  withholdingTax?: Minor;
};

export type Investment = {
  id: string;
  ref: string;
  investorId: string;
  amount: Minor;
  effectiveDate: IsoDate;
  tenor: { value: number; unit: string };
  tenorMonths: number;
  annualRate: number;
  maturityDate: IsoDate;
  payoutFrequency: string;
  /** Contractual interest per month (rounded per the investment rounding rules). */
  monthlyInterest: Minor;
  payouts: InvestmentPayout[];
  status: InvestmentStatus;
  accountOfficerId?: string;
  rolledFromId?: string;
  liquidation?: { date: IsoDate; reason: string; accruedInterest: Minor; penalty: Minor; payout: Minor; by: string; at: IsoDateTime };
  createdAt: IsoDateTime;
  createdBy: string;
  approvedAt?: IsoDateTime;
  notes?: string;
  migration?: { source: string; sourceRow: string; importedAt: IsoDateTime; accountOfficerName?: string };
};

// ---------------------------------------------------------------------------
// Finance (statements)
// ---------------------------------------------------------------------------

export type FinanceEntryKind = "EXPENSE" | "OTHER_INCOME" | "BANK_BALANCE";

export type FinanceEntry = {
  id: string;
  kind: FinanceEntryKind;
  /** Accounting period YYYY-MM. */
  period: string;
  date: IsoDate;
  category: string;
  amount: Minor;
  description: string;
  reference?: string;
  createdBy: string;
  createdAt: IsoDateTime;
  reversed?: { by: string; at: IsoDateTime; reason: string };
};

export type Placement = {
  id: string;
  ref: string;
  institution: string;
  amount: Minor;
  annualRate: number;
  startDate: IsoDate;
  maturityDate: IsoDate;
  status: "ACTIVE" | "MATURED" | "TERMINATED";
  createdBy: string;
  createdAt: IsoDateTime;
};

export type FixedAsset = {
  id: string;
  name: string;
  category: string;
  cost: Minor;
  acquiredOn: IsoDate;
  usefulLifeMonths: number;
  status: "IN_USE" | "DISPOSED";
  createdBy: string;
  createdAt: IsoDateTime;
};

// ---------------------------------------------------------------------------
// Governance
// ---------------------------------------------------------------------------

export type RequestDecision = {
  actorId: string;
  actor: string;
  roleId: string;
  decision: "approved" | "recommended" | "rejected" | "returned";
  comment?: string;
  at: IsoDateTime;
};

export type RequestStep = {
  id: string;
  name: string;
  status: "pending" | "current" | "approved" | "rejected" | "returned" | "skipped";
  mode: "any" | "all";
  approverRoles: string[];
  slaHours: number;
  condition?: string;
  decisions: RequestDecision[];
  startedAt?: IsoDateTime;
  dueAt?: IsoDateTime;
  completedAt?: IsoDateTime;
};

export type PendingRequest = {
  id: string;
  action: WorkflowAction;
  workflowId?: string;
  workflowVersion?: number;
  steps?: RequestStep[];
  /** Values the step conditions are evaluated against (e.g. amount in major units). */
  context?: Record<string, number>;
  entityType: string;
  entityId: string;
  entityLabel: string;
  summary: string;
  payload: Record<string, unknown>;
  makerId: string;
  makerName: string;
  createdAt: IsoDateTime;
  status: "PENDING" | "APPROVED" | "REJECTED" | "RETURNED";
  checkerId?: string;
  checkerName?: string;
  decidedAt?: IsoDateTime;
  decisionNote?: string;
};

export type AuditEntry = {
  id: string;
  at: IsoDateTime;
  actorId: string;
  actorName: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string;
  entityLabel?: string;
  summary: string;
  changes?: { field: string; before?: string; after?: string }[];
  reason?: string;
  outcome: "SUCCESS" | "BLOCKED";
};

export type Db = {
  config: Config;
  roles: Role[];
  users: User[];
  products: LoanProduct[];
  borrowers: Borrower[];
  bureauReports: BureauReport[];
  loans: Loan[];
  requests: PendingRequest[];
  audit: AuditEntry[];
  seq: Record<string, number>;
  investors: Investor[];
  investments: Investment[];
  placements: Placement[];
  financeEntries: FinanceEntry[];
  fixedAssets: FixedAsset[];
};

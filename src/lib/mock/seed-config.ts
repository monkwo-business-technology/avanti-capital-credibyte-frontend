/**
 * Initial configuration records for the demo tenant. In the deployed system these are rows in the
 * configuration tables, editable from Administration; nothing here is referenced directly by business logic.
 */
import { allPermissionKeys } from "../domain/permissions";
import type { BusinessRule, Config, LoanProduct, LookupItem, Role, User, WorkflowDefinition } from "../domain/types";

const l = (code: string, label: string, meta?: LookupItem["meta"], description?: string): LookupItem => ({ code, label, status: "ACTIVE", meta, description });
const N = (major: number) => major * 100; // NGN minor units (kobo) for seed values only

export function seedConfig(businessDate: string): Config {
  return {
    settings: {
      institutionName: "Avanti Capital Limited",
      currencyCode: "NGN",
      currencySymbol: "₦",
      minorUnits: 2,
      roundingMode: "HALF_UP",
      locale: "en-NG",
      businessDate,
      borrowerRefPrefix: "BRW-",
      loanRefPrefix: "LN-",
      minReasonLength: 5,
    },
    lookups: {
      borrowerTypes: [l("INDIVIDUAL", "Individual", { ageApplies: "true" }), l("BUSINESS", "Business", { ageApplies: "false" })],
      documentTypes: [
        l("GOV_ID", "Government ID"),
        l("PROOF_INCOME", "Proof of Income"),
        l("PROOF_ADDRESS", "Proof of Address"),
        l("CAC_CERT", "Certificate of Incorporation"),
        l("BANK_STATEMENT", "Bank Statement (6 months)"),
        l("BOARD_RESOLUTION", "Board Resolution"),
        l("LOAN_AGREEMENT", "Signed Loan Agreement"),
      ],
      collateralTypes: [l("VEHICLE", "Motor Vehicle"), l("REAL_ESTATE", "Real Estate"), l("EQUIPMENT", "Equipment"), l("CASH_DEPOSIT", "Cash Deposit"), l("GUARANTEE", "Personal Guarantee")],
      paymentMethods: [l("BANK_TRANSFER", "Bank Transfer"), l("DIRECT_DEBIT", "Direct Debit"), l("CARD", "Card"), l("USSD", "USSD"), l("CASH", "Cash at Branch"), l("SECURITY_DEPOSIT", "Security deposit (applied)")],
      disbursementChannels: [l("BANK_TRANSFER", "Bank Transfer (NIP)"), l("WALLET", "Mobile Wallet"), l("CHEQUE", "Cheque"), l("MIGRATED", "Migrated (legacy register)")],
      collectionChannels: [l("CALL", "Phone Call"), l("SMS", "SMS"), l("EMAIL", "Email"), l("VISIT", "Field Visit"), l("NOTICE", "Demand Notice")],
      loanPurposes: [
        l("PERSONAL", "Personal"),
        l("EDUCATION", "Education"),
        l("MEDICAL", "Medical"),
        l("HOME_IMPROVEMENT", "Home Improvement"),
        l("WORKING_CAPITAL", "Working Capital"),
        l("ASSET_PURCHASE", "Asset Purchase"),
        l("AGRICULTURE", "Agriculture"),
      ],
      repaymentFrequencies: [
        l("WEEKLY", "Weekly", { periodsPerYear: 52, daysPerPeriod: 7 }),
        l("BIWEEKLY", "Every two weeks", { periodsPerYear: 26, daysPerPeriod: 14 }),
        l("MONTHLY", "Monthly", { periodsPerYear: 12, monthsPerPeriod: 1 }),
        l("QUARTERLY", "Quarterly", { periodsPerYear: 4, monthsPerPeriod: 3 }),
      ],
      interestMethods: [
        l("REDUCING_BALANCE", "Reducing balance", { algorithm: "REDUCING_BALANCE" }, "Interest on the outstanding balance; equal installments"),
        l("FLAT", "Flat rate", { algorithm: "FLAT" }, "Interest on the original principal for the full tenure"),
      ],
      rejectionReasons: [l("LOW_SCORE", "Credit score below threshold"), l("HIGH_DTI", "Debt-to-income too high"), l("KYC_FAIL", "KYC not satisfied"), l("POLICY", "Outside credit policy")],
      returnReasons: [l("MISSING_DOCS", "Missing documents"), l("AMOUNT_CHANGE", "Amount or tenure to be revised"), l("DATA_ERROR", "Data capture error")],
      reversalReasons: [l("BOUNCED", "Returned cheque / bounce"), l("WRONG_LOAN", "Posted to wrong loan"), l("AMOUNT_ERROR", "Amount captured incorrectly"), l("DUPLICATE", "Duplicate posting")],
      writeOffReasons: [l("UNCOLLECTIBLE_180", "Uncollectible after 180 DPD"), l("DECEASED", "Borrower deceased"), l("INSOLVENCY", "Borrower insolvent"), l("FRAUD", "Fraud")],
      cancellationReasons: [l("WITHDRAWN", "Borrower withdrew request"), l("DUPLICATE", "Duplicate application"), l("TERMS_DECLINED", "Borrower declined terms")],
      waiverReasons: [l("GOODWILL", "Goodwill / customer retention"), l("SYSTEM_ERROR", "System or posting error"), l("HARDSHIP", "Hardship")],
      riskTiers: [l("A", "Tier A — Low risk"), l("B", "Tier B — Moderate"), l("C", "Tier C — Elevated"), l("D", "Tier D — High risk")],
      tenorUnits: [l("MONTHS", "Months", { months: 1, aliases: "month,months,mo,mos,mth,mths" }), l("YEARS", "Years", { months: 12, aliases: "year,years,yr,yrs" })],
      investorTypes: [l("INDIVIDUAL", "Individual"), l("CORPORATE", "Corporate")],
      investmentPayoutFrequencies: [l("MONTHLY", "Monthly interest", { months: 1 }), l("QUARTERLY", "Quarterly interest", { months: 3 }), l("AT_MATURITY", "Interest at maturity", { months: 0 })],
      liquidationReasons: [l("INVESTOR_REQUEST", "Investor request"), l("EMERGENCY", "Investor emergency"), l("REPRICING", "Repricing / renegotiation")],
      expenseCategories: [l("STAFF_COST", "Staff cost"), l("DEPRECIATION", "Depreciation"), l("RENT", "Rent"), l("UTILITIES", "Utilities"), l("MISCELLANEOUS", "Miscellaneous")],
      incomeCategories: [l("PLACEMENT_INCOME", "Placement incomes"), l("OTHER_INCOME", "Other income")],
      fixedAssetCategories: [l("FURNITURE_EQUIPMENT", "Office furniture & equipment", { usefulLifeMonths: 60 }), l("VEHICLE", "Vehicle", { usefulLifeMonths: 48 })],
      placementInstitutions: [l("TBC", "Institution to be confirmed")],
    },
    agingBuckets: [
      { code: "CURRENT", label: "Current", minDpd: 0, maxDpd: 0, tone: "success" },
      { code: "DPD_1_30", label: "1-30 DPD", minDpd: 1, maxDpd: 30, tone: "info" },
      { code: "DPD_31_60", label: "31-60 DPD", minDpd: 31, maxDpd: 60, tone: "warning" },
      { code: "DPD_61_90", label: "61-90 DPD", minDpd: 61, maxDpd: 90, tone: "danger" },
      { code: "DPD_90_PLUS", label: "90+ DPD", minDpd: 91, maxDpd: null, tone: "danger" },
    ],
    workflows: seedWorkflows(),
    rules: seedRules(),
    kycRequirements: [
      { borrowerType: "INDIVIDUAL", documentTypes: ["GOV_ID", "PROOF_INCOME"] },
      { borrowerType: "BUSINESS", documentTypes: ["CAC_CERT", "BANK_STATEMENT", "GOV_ID"] },
    ],
    bureauProfiles: [
      {
        id: "cbp_primary",
        name: "National Credit Bureau (sandbox)",
        active: true,
        validityDays: 30,
        timeoutMs: 8000,
        simulateOutage: false,
        scoreBands: [
          { min: 300, max: 579, label: "Poor", tone: "danger" },
          { min: 580, max: 649, label: "Fair", tone: "warning" },
          { min: 650, max: 739, label: "Good", tone: "info" },
          { min: 740, max: 850, label: "Excellent", tone: "success" },
        ],
        mockResponses: [
          { primaryId: "ID-998877", score: 710, defaults: 0 },
          { primaryId: "ID-100205", score: 720, defaults: 0 },
          { primaryId: "ID-100206", score: 580, defaults: 2 },
          { primaryId: "ID-100201", score: 745, defaults: 0 },
          { primaryId: "ID-100202", score: 668, defaults: 0 },
          { primaryId: "ID-100203", score: 690, defaults: 0 },
          { primaryId: "ID-100208", score: 702, defaults: 0 },
          { primaryId: "ID-100209", score: 781, defaults: 0 },
          { primaryId: "ID-100210", score: 676, defaults: 0 },
          { primaryId: "RC-778812", score: 705, defaults: 0 },
          { primaryId: "RC-554433", score: 655, defaults: 0 },
        ],
        fieldMappings: { identifier: "borrower.primaryId", fullName: "borrower.name", dateOfBirth: "borrower.dateOfBirth", score: "report.creditScore", defaults: "report.defaultCount" },
      },
      {
        id: "cbp_secondary",
        name: "Secondary Bureau (standby)",
        active: false,
        validityDays: 45,
        timeoutMs: 10000,
        simulateOutage: false,
        scoreBands: [
          { min: 300, max: 599, label: "High risk", tone: "danger" },
          { min: 600, max: 699, label: "Medium risk", tone: "warning" },
          { min: 700, max: 850, label: "Low risk", tone: "success" },
        ],
        mockResponses: [],
        fieldMappings: { identifier: "borrower.primaryId", score: "report.score" },
      },
    ],
  };
}

const view = ["dashboard.view", "borrowers.view", "applications.view", "collections.view", "reports.view", "products.view"];

export function seedRoles(): Role[] {
  return [
    { id: "role_sysadmin", name: "System Administrator", description: "Holds every permission by default.", permissions: [...allPermissionKeys], approvalLimit: N(100_000_000), status: "ACTIVE" },
    {
      id: "role_admin",
      name: "Product & Compliance Administrator",
      description: "Configures products, rules, lookups, bureau connector, roles and policies.",
      permissions: [...view, "products.manage", "config.manage", "bureau.configure", "roles.manage", "users.manage", "brand.manage", "approvals.view", "approvals.decide", "audit.view", "rules.manage", "workflows.manage", "migration.import", "finance.view", "investments.view"],
      approvalLimit: null,
      status: "ACTIVE",
    },
    {
      id: "role_lo",
      name: "Loan Officer",
      description: "Onboards borrowers, captures applications, verifies documents and runs eligibility checks.",
      permissions: [...view, "borrowers.create", "borrowers.documents.upload", "borrowers.kyc.verify", "applications.create", "applications.collateral.manage", "bureau.check", "applications.review", "waivers.request", "collections.manage", "approvals.view"],
      approvalLimit: null,
      status: "ACTIVE",
    },
    {
      id: "role_ca",
      name: "Credit Analyst",
      description: "Underwrites applications, runs bureau checks and approves within authority limits.",
      permissions: [...view, "applications.review", "applications.approve", "applications.eligibility.override", "applications.collateral.manage", "bureau.check", "approvals.view", "audit.view"],
      approvalLimit: N(500_000),
      status: "ACTIVE",
    },
    {
      id: "role_hoc",
      name: "Head of Credit",
      description: "Senior credit authority for larger exposures and restructuring.",
      permissions: [...view, "applications.review", "applications.approve", "applications.eligibility.override", "bureau.check", "loans.restructure", "approvals.view", "approvals.decide", "audit.view", "investments.view", "finance.view"],
      approvalLimit: N(5_000_000),
      status: "ACTIVE",
    },
    {
      id: "role_ops",
      name: "Operations / Treasury Officer",
      description: "Disburses, posts and reconciles repayments, manages closures and write-offs.",
      permissions: [...view, "disbursements.execute", "loans.cancel", "repayments.post", "repayments.reverse", "repayments.payoff", "loans.writeoff", "collections.delinquency.run", "approvals.view", "approvals.decide", "investments.view", "investments.manage", "finance.view", "finance.manage"],
      approvalLimit: null,
      status: "ACTIVE",
    },
    {
      id: "role_col",
      name: "Collections Officer",
      description: "Works overdue accounts, logs activities and Promise-to-Pay, requests waivers.",
      permissions: [...view, "collections.manage", "collections.delinquency.run", "waivers.request", "loans.restructure", "approvals.view"],
      approvalLimit: null,
      status: "ACTIVE",
    },
    {
      id: "role_ao",
      name: "Account Officer",
      description: "Relationship manager for borrowers and investors: originates loans, books investments, follows up repayments.",
      permissions: [...view, "borrowers.create", "borrowers.documents.upload", "applications.create", "applications.collateral.manage", "bureau.check", "collections.manage", "waivers.request", "investments.view", "investments.manage", "approvals.view"],
      approvalLimit: null,
      status: "ACTIVE",
    },
    { id: "role_aud", name: "Auditor / Management", description: "Read-only access to dashboards, reports, ledgers and audit trails.", permissions: [...view, "approvals.view", "audit.view", "investments.view", "finance.view"], approvalLimit: null, status: "ACTIVE" },
  ];
}

export function seedUsers(): User[] {
  return [
    { id: "u_sys", name: "System Admin", email: "sysadmin@avanti.example", authProviders: ["LOCAL", "MICROSOFT"], roleId: "role_sysadmin", status: "ACTIVE" },
    { id: "u_admin", name: "Adaeze Okafor", email: "adaeze.okafor@avanti.example", authProviders: ["LOCAL", "MICROSOFT"], roleId: "role_admin", status: "ACTIVE" },
    { id: "u_admin2", name: "Segun Lawal", email: "segun.lawal@avanti.example", authProviders: ["LOCAL", "MICROSOFT"], roleId: "role_admin", status: "ACTIVE" },
    { id: "u_lo", name: "Tunde Bakare", email: "tunde.bakare@avanti.example", authProviders: ["LOCAL", "MICROSOFT"], roleId: "role_lo", status: "ACTIVE" },
    { id: "u_lo2", name: "Chiamaka Eze", email: "chiamaka.eze@avanti.example", authProviders: ["LOCAL", "MICROSOFT"], roleId: "role_lo", status: "ACTIVE" },
    { id: "u_ca", name: "Ibrahim Musa", email: "ibrahim.musa@avanti.example", authProviders: ["LOCAL", "MICROSOFT"], roleId: "role_ca", status: "ACTIVE" },
    { id: "u_hoc", name: "Funmi Adeyemi", email: "funmi.adeyemi@avanti.example", authProviders: ["LOCAL", "MICROSOFT"], roleId: "role_hoc", status: "ACTIVE" },
    { id: "u_ops", name: "Emeka Nwosu", email: "emeka.nwosu@avanti.example", authProviders: ["LOCAL", "MICROSOFT"], roleId: "role_ops", status: "ACTIVE" },
    { id: "u_col", name: "Zainab Bello", email: "zainab.bello@avanti.example", authProviders: ["LOCAL", "MICROSOFT"], roleId: "role_col", status: "ACTIVE" },
    { id: "u_aud", name: "Grace Olatunji", email: "grace.olatunji@avanti.example", authProviders: ["LOCAL", "MICROSOFT"], roleId: "role_aud", status: "ACTIVE" },
    // Account officers named on the loan and investment registers (aliases match the register's "account officer user").
    { id: "u_sheriff", name: "Sheriff", alias: "SHERIFF", email: "sheriff@avanti.example", authProviders: ["LOCAL", "MICROSOFT"], roleId: "role_ao", status: "ACTIVE" },
    { id: "u_seun", name: "Seun", alias: "SEUN", email: "seun@avanti.example", authProviders: ["LOCAL", "MICROSOFT"], roleId: "role_ao", status: "ACTIVE" },
    { id: "u_akinpelu", name: "Akinpelu", alias: "AKINPELU", email: "akinpelu@avanti.example", authProviders: ["LOCAL", "MICROSOFT"], roleId: "role_ao", status: "ACTIVE" },
  ];
}

const baseEligibility = {
  minAge: null,
  maxAge: null,
  minMonthlyIncome: null,
  maxActiveLoans: null,
  maxDebtToIncome: null,
  collateralRequiredAbove: null,
  bureauCheckRequired: true,
  minBureauScore: null,
  maxBureauDefaults: null,
  automatedOnSubmit: true,
};

export function seedProducts(now: string, effectiveFrom: string): LoanProduct[] {
  return [
    {
      id: "prd_pers",
      code: "LN-PERS-01",
      name: "Personal Loan",
      description: "Unsecured personal loan for salaried individuals, reducing-balance pricing.",
      borrowerType: "INDIVIDUAL",
      currency: "NGN",
      principalMin: N(10_000),
      principalMax: N(1_000_000),
      tenureMin: 3,
      tenureMax: 24,
      frequency: "MONTHLY",
      interestMethod: "REDUCING_BALANCE",
      annualRate: 18,
      gracePeriodDays: 3,
      fees: [{ code: "ORIGINATION", label: "Origination fee", type: "PERCENT", value: 2, timing: "UPFRONT" }],
      penalty: { type: "PERCENT_OF_OVERDUE", value: 5 },
      waterfall: ["PENALTY", "FEE", "INTEREST", "PRINCIPAL"],
      eligibility: { ...baseEligibility, minAge: 21, maxAge: 60, minMonthlyIncome: N(50_000), maxActiveLoans: 2, maxDebtToIncome: 60, collateralRequiredAbove: N(250_000), minBureauScore: 650, maxBureauDefaults: 0 },
      status: "ACTIVE",
      version: 3,
      effectiveFrom,
      updatedAt: now,
    },
    {
      id: "prd_sme",
      code: "LN-SME-01",
      name: "SME Working Capital",
      description: "Working capital for registered businesses, flat-rate pricing with a monthly management fee.",
      borrowerType: "BUSINESS",
      currency: "NGN",
      principalMin: N(200_000),
      principalMax: N(10_000_000),
      tenureMin: 3,
      tenureMax: 12,
      frequency: "MONTHLY",
      interestMethod: "FLAT",
      annualRate: 24,
      gracePeriodDays: 5,
      fees: [
        { code: "ORIGINATION", label: "Origination fee", type: "PERCENT", value: 1.5, timing: "UPFRONT" },
        { code: "MANAGEMENT", label: "Management fee", type: "PERCENT", value: 0.5, timing: "AMORTIZED" },
      ],
      penalty: { type: "FLAT", value: N(5_000) },
      waterfall: ["PENALTY", "FEE", "INTEREST", "PRINCIPAL"],
      eligibility: { ...baseEligibility, minMonthlyIncome: N(300_000), maxActiveLoans: 2, maxDebtToIncome: 70, collateralRequiredAbove: N(2_000_000), minBureauScore: 600, maxBureauDefaults: 1 },
      status: "ACTIVE",
      version: 2,
      effectiveFrom,
      updatedAt: now,
    },
    {
      id: "prd_sal",
      code: "LN-SAL-01",
      name: "Salary Advance",
      description: "Short-tenure advance against salary with a flat processing fee.",
      borrowerType: "INDIVIDUAL",
      currency: "NGN",
      principalMin: N(20_000),
      principalMax: N(500_000),
      tenureMin: 1,
      tenureMax: 6,
      frequency: "MONTHLY",
      interestMethod: "REDUCING_BALANCE",
      annualRate: 30,
      gracePeriodDays: 0,
      fees: [{ code: "PROCESSING", label: "Processing fee", type: "FLAT", value: N(1_500), timing: "UPFRONT" }],
      penalty: { type: "FLAT", value: N(1_000) },
      waterfall: ["PENALTY", "INTEREST", "FEE", "PRINCIPAL"],
      eligibility: { ...baseEligibility, minAge: 18, maxAge: 65, minMonthlyIncome: N(40_000), maxActiveLoans: 1, maxDebtToIncome: 50, minBureauScore: 600, maxBureauDefaults: 0 },
      status: "ACTIVE",
      version: 1,
      effectiveFrom,
      updatedAt: now,
    },
    {
      id: "prd_corp",
      code: "LN-CORP-01",
      name: "Corporate Term Loan",
      description: "Short-term corporate facility with flat monthly interest on the original principal and a refundable security deposit.",
      borrowerType: "BUSINESS",
      currency: "NGN",
      principalMin: N(1_000_000),
      principalMax: N(100_000_000),
      tenureMin: 1,
      tenureMax: 12,
      frequency: "MONTHLY",
      interestMethod: "FLAT",
      annualRate: 60,
      annualRateMin: 48,
      annualRateMax: 60,
      securityDepositPercent: 5,
      gracePeriodDays: 0,
      fees: [],
      penalty: { type: "PERCENT_OF_OVERDUE", value: 0 },
      waterfall: ["PENALTY", "FEE", "INTEREST", "PRINCIPAL"],
      eligibility: { ...baseEligibility, bureauCheckRequired: false, automatedOnSubmit: true },
      status: "ACTIVE",
      version: 1,
      effectiveFrom,
      updatedAt: now,
    },
    {
      id: "prd_agri",
      code: "LN-AGRI-01",
      name: "Agri Input Finance",
      description: "Seasonal input finance for smallholder farmers, quarterly repayments.",
      borrowerType: "INDIVIDUAL",
      currency: "NGN",
      principalMin: N(50_000),
      principalMax: N(2_000_000),
      tenureMin: 2,
      tenureMax: 4,
      frequency: "QUARTERLY",
      interestMethod: "FLAT",
      annualRate: 15,
      gracePeriodDays: 10,
      fees: [{ code: "INSURANCE", label: "Crop insurance", type: "PERCENT", value: 1, timing: "UPFRONT" }],
      penalty: { type: "PERCENT_OF_OVERDUE", value: 2 },
      waterfall: ["PENALTY", "FEE", "INTEREST", "PRINCIPAL"],
      eligibility: { ...baseEligibility, minAge: 18, maxAge: 70, maxActiveLoans: 1, collateralRequiredAbove: N(1_000_000), minBureauScore: 550, maxBureauDefaults: 1 },
      status: "DRAFT",
      version: 1,
      effectiveFrom,
      updatedAt: now,
    },
  ];
}

const step = (id: string, name: string, approverRoles: string[], slaHours: number, condition?: string, mode: "any" | "all" = "any") => ({ id, name, approverRoles, mode, slaHours, condition });

/** Approval workflows (replace the former single-step maker-checker policies). Conditions use major currency units. */
export function seedWorkflows(): WorkflowDefinition[] {
  const wf = (action: WorkflowDefinition["action"], name: string, description: string, enabled: boolean, steps: WorkflowDefinition["steps"]): WorkflowDefinition => ({ id: `wf_${action.toLowerCase()}`, action, name, description, enabled, steps, version: 1 });
  return [
    wf("LOAN_APPROVAL", "Loan approval", "Credit analysis, then higher authorities by amount. Approvers are also bound by their role approval limit.", true, [
      step("ca", "Credit analysis", ["role_ca", "role_hoc"], 24),
      step("hoc", "Head of Credit approval", ["role_hoc"], 24, "amount > 500000"),
      step("md", "Managing Director approval", ["role_sysadmin"], 48, "amount > 5000000"),
    ]),
    wf("PRODUCT_ACTIVATION", "Loan product activation", "A second administrator approves before a product goes live.", true, [step("compliance", "Compliance approval", ["role_admin", "role_sysadmin"], 24)]),
    wf("PENALTY_WAIVER", "Penalty waiver", "Operations approve waivers; larger waivers also need the Head of Credit.", true, [
      step("ops", "Operations approval", ["role_ops", "role_hoc", "role_sysadmin"], 24),
      step("hoc", "Head of Credit approval", ["role_hoc"], 24, "amount > 100000"),
    ]),
    wf("WRITE_OFF", "Loan write-off", "Head of Credit review, then Managing Director approval.", true, [
      step("hoc", "Head of Credit review", ["role_hoc"], 48),
      step("md", "Managing Director approval", ["role_sysadmin"], 48),
    ]),
    wf("RESTRUCTURE", "Loan restructuring", "New schedules take effect after Head of Credit approval.", true, [step("hoc", "Head of Credit approval", ["role_hoc", "role_sysadmin"], 48)]),
    wf("REPAYMENT_REVERSAL", "Repayment reversal", "Reversals need a second Operations approver when enabled.", false, [step("ops", "Operations approval", ["role_ops", "role_hoc"], 24)]),
    wf("DISBURSEMENT", "Disbursement", "Funds are released after Treasury approval when enabled.", false, [step("treasury", "Treasury approval", ["role_ops", "role_sysadmin"], 8)]),
    wf("CONFIG_CHANGE", "Rule change", "Dual control for rule changes when enabled.", false, [step("admin", "Administrator approval", ["role_admin", "role_sysadmin"], 24)]),
    wf("INVESTMENT_BOOKING", "Investment booking", "Treasury confirms receipt of funds; large placements also need the Managing Director.", true, [
      step("treasury", "Treasury review", ["role_ops", "role_sysadmin"], 24),
      step("md", "Managing Director approval", ["role_sysadmin"], 48, "amount > 50000000"),
    ]),
    wf("INVESTMENT_LIQUIDATION", "Investment liquidation", "Early liquidations need Treasury and Managing Director approval.", true, [
      step("treasury", "Treasury review", ["role_ops"], 24),
      step("md", "Managing Director approval", ["role_sysadmin"], 48),
    ]),
  ];
}

const enumOpts = (...values: [string, string][]) => values.map(([value, label]) => ({ value, label }));

/** Business rules registry: every limit, rate, toggle and policy value the system evaluates. */
export function seedRules(): BusinessRule[] {
  const r = (key: string, group: string, label: string, description: string, type: BusinessRule["type"], value: BusinessRule["value"], extra: Partial<BusinessRule> = {}): BusinessRule => ({ key, group, label, description, type, value, defaultValue: value, ...extra });
  return [
    // Finance & statements
    r("finance.revenue.recognition", "Finance", "Interest income recognition", "How loan interest is recognised in a monthly income statement.", "enum", "MONTHLY_CONTRACTUAL", { options: enumOpts(["MONTHLY_CONTRACTUAL", "Monthly contractual interest on loans outstanding"], ["INSTALMENT_DUE", "Interest of instalments falling due in the month"]), source: "Sample statement: gross revenue = sum of monthly loan interest" }),
    r("finance.loanProvision.rate", "Finance", "Loan loss provision rate", "Provision charged each period, as a percentage of the provision basis.", "percent", 10, { min: 0, max: 100, source: "Sample statement: 715,499.90 = 10% of gross income" }),
    r("finance.loanProvision.basis", "Finance", "Loan loss provision basis", "Amount the provision rate is applied to.", "enum", "GROSS_INCOME", { options: enumOpts(["GROSS_INCOME", "Gross income"], ["LOANS_AND_ADVANCES", "Loans & advances"], ["OVERDUE_BALANCE", "Overdue loan balances"]) }),
    r("finance.tax.rate", "Finance", "Tax provision rate", "Tax provision on positive net income.", "percent", 20, { min: 0, max: 100, source: "Sample statement: tax provision (20%)" }),
    r("finance.placementIncome.source", "Finance", "Placement income source", "Use recorded placement income entries or accrue from the placements register.", "enum", "RECORDED_ENTRIES", { options: enumOpts(["RECORDED_ENTRIES", "Recorded income entries"], ["ACCRUED_FROM_REGISTER", "Accrued from placements register"]) }),
    r("finance.depreciation.source", "Finance", "Depreciation source", "Use recorded depreciation entries or compute straight-line from the fixed asset register.", "enum", "RECORDED_ENTRIES", { options: enumOpts(["RECORDED_ENTRIES", "Recorded expense entries"], ["COMPUTED_FROM_REGISTER", "Computed from fixed asset register"]) }),
    r("finance.fixedAssets.presentation", "Finance", "Fixed asset presentation", "Show fixed assets at cost or at net book value on the statement of financial position.", "enum", "COST", { options: enumOpts(["COST", "Cost"], ["NET_BOOK_VALUE", "Net book value"]), source: "Sample statement shows assets at cost" }),
    r("finance.placementRefPrefix", "Finance", "Placement reference prefix", "Prefix for placement references.", "text", "PLC-"),
    // Investments
    r("investments.interest.roundingIncrement", "Investments", "Interest rounding increment", "Monthly investment interest is rounded to this many minor units (100 = whole naira).", "number", 100, { min: 1, source: "Investment register rounds 733,333.33 up to 733,334.00" }),
    r("investments.interest.roundingMode", "Investments", "Interest rounding mode", "Rounding direction for monthly investment interest.", "enum", "UP", { options: enumOpts(["UP", "Up"], ["HALF_UP", "Half up"], ["HALF_EVEN", "Half even"], ["DOWN", "Down"]) }),
    r("investments.amount.min", "Investments", "Minimum investment", "Smallest amount accepted for a new investment. To be confirmed by Avanti.", "money", 0, { min: 0 }),
    r("investments.rate.min", "Investments", "Minimum investment rate", "Lowest rate (p.a.) allowed when booking. To be confirmed by Avanti.", "percent", 0, { min: 0, max: 100 }),
    r("investments.rate.max", "Investments", "Maximum investment rate", "Highest rate (p.a.) allowed when booking. To be confirmed by Avanti.", "percent", 100, { min: 0, max: 100 }),
    r("investments.tenor.maxMonths", "Investments", "Maximum tenor (months)", "Longest tenor accepted for a new investment.", "number", 60, { min: 1, unit: "months" }),
    r("investments.withholdingTax.rate", "Investments", "Withholding tax on interest", "Withheld from interest payouts. Set to the applicable rate (to be confirmed by Avanti).", "percent", 0, { min: 0, max: 100 }),
    r("investments.earlyLiquidation.penaltyRate", "Investments", "Early liquidation penalty", "Percentage of unpaid accrued interest forfeited on early liquidation (to be confirmed).", "percent", 0, { min: 0, max: 100 }),
    r("investments.rollover.windowDays", "Investments", "Rollover window", "Days before maturity from which an investment can be rolled over.", "number", 30, { min: 0, unit: "days" }),
    r("investments.refPrefix", "Investments", "Investment reference prefix", "Prefix for investment references.", "text", "INV-"),
    r("investments.investorRefPrefix", "Investments", "Investor reference prefix", "Prefix for investor references.", "text", "IVR-"),
    // Loans
    r("loans.securityDeposit.collection", "Loans", "Security deposit collection", "Deduct the deposit from the disbursed amount or collect it separately.", "enum", "DEDUCT_FROM_DISBURSEMENT", { options: enumOpts(["DEDUCT_FROM_DISBURSEMENT", "Deduct from disbursement"], ["COLLECT_SEPARATELY", "Collect separately"]) }),
    r("loans.securityDeposit.refundBeforeClosure", "Loans", "Refund deposit before closure", "Allow refunding a held deposit while the loan is still running.", "boolean", false),
    r("loans.register.instalmentRoundingIncrement", "Loans", "Register instalment rounding increment", "Instalment shown on the loan portfolio register is rounded to this many minor units (100 = whole naira).", "number", 100, { min: 1, source: "Loan register shows 14,083,333.33 as 14,083,334.00" }),
    r("loans.register.instalmentRoundingMode", "Loans", "Register instalment rounding mode", "Rounding direction for the register instalment.", "enum", "UP", { options: enumOpts(["UP", "Up"], ["HALF_UP", "Half up"], ["HALF_EVEN", "Half even"], ["DOWN", "Down"]) }),
    r("loans.securityDeposit.applyPaymentMethod", "Loans", "Deposit application payment method", "Payment method code used when a deposit is applied to a loan balance.", "text", "SECURITY_DEPOSIT"),
    // Approval workflow
    r("workflow.sod.makerCannotApprove", "Approval workflow", "Initiator cannot approve", "The user who initiated a request cannot decide any of its steps.", "boolean", true, { source: "PRD 3.3" }),
    r("workflow.sod.oneDecisionPerUser", "Approval workflow", "One decision per user", "A user may decide only one step of the same request.", "boolean", true),
    r("workflow.sla.warnWithin", "Approval workflow", "SLA warning threshold", "Requests turn amber when their step is due within this time.", "duration", { amount: 4, unit: "hours" }),
    // Identity & access
    r("auth.local.enabled", "Identity & access", "Email and password sign-in", "Allow sign-in with email and password.", "boolean", true),
    r("auth.microsoft.enabled", "Identity & access", "Microsoft sign-in (SSO)", "Allow sign-in with Microsoft Entra ID. Requires the tenant and client IDs in the environment.", "boolean", true),
    r("auth.microsoft.linkByEmail", "Identity & access", "Link Microsoft accounts by email", "A Microsoft sign-in is accepted for an existing active user with the same email address.", "boolean", true),
    r("auth.password.minLength", "Identity & access", "Minimum password length", "Minimum characters in a password.", "number", 12, { min: 8, unit: "characters" }),
    r("auth.password.requireUppercase", "Identity & access", "Require uppercase letter", "Passwords must contain an uppercase letter.", "boolean", true),
    r("auth.password.requireLowercase", "Identity & access", "Require lowercase letter", "Passwords must contain a lowercase letter.", "boolean", true),
    r("auth.password.requireNumber", "Identity & access", "Require number", "Passwords must contain a digit.", "boolean", true),
    r("auth.password.requireSymbol", "Identity & access", "Require symbol", "Passwords must contain a symbol.", "boolean", true),
    r("auth.lockout.maxAttempts", "Identity & access", "Failed sign-ins before lockout", "Consecutive failed password attempts that lock the account.", "number", 5, { min: 1 }),
    r("auth.lockout.duration", "Identity & access", "Lockout duration", "How long a locked account stays locked.", "duration", { amount: 30, unit: "minutes" }),
    r("auth.session.duration", "Identity & access", "Session duration", "How long a sign-in stays valid.", "duration", { amount: 8, unit: "hours" }),
    r("auth.password.changeOnFirstSignIn", "Identity & access", "Change initial password", "Users must change an administrator-issued password at first sign-in.", "boolean", true),
    // API & data
    r("api.list.defaultPageSize", "System", "Default list page size", "Records returned per page when a client does not ask for a size.", "number", 200, { min: 1 }),
    r("api.list.maxPageSize", "System", "Maximum list page size", "Upper bound on records returned per page.", "number", 1000, { min: 1 }),
    // Migration
    r("migration.tolerance", "Migration", "Reconciliation tolerance", "Differences up to this amount (minor units) are treated as rounding when checking legacy registers.", "money", 100, { min: 0 }),
    r("migration.performingStatusLabel", "Migration", "Performing status label", "Register status text that means the loan is performing.", "text", "ok"),
    r("migration.defaultBorrowerType", "Migration", "Default borrower type", "Borrower type for register rows without one.", "text", "BUSINESS"),
    r("migration.placeholderIdPrefix", "Migration", "Placeholder ID prefix", "Prefix of the temporary primary ID given to migrated borrowers until KYC is completed.", "text", "MIG-"),
    r("migration.defaultLoanPurpose", "Migration", "Default loan purpose", "Purpose code for migrated loans.", "text", "WORKING_CAPITAL"),
    r("migration.disbursementChannel", "Migration", "Migration disbursement channel", "Disbursement channel code recorded on migrated loans.", "text", "MIGRATED"),
  ];
}

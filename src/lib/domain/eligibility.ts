import { yearsBetween } from "./dates";
import type { Borrower, BorrowerDocument, BureauReport, Collateral, EligibilityResult, EligibilityRules, IsoDate, Minor, RuleOutcome, ScoreBand } from "./types";

export type EligibilityInput = {
  rules: EligibilityRules;
  borrower: Borrower;
  /** Individual borrower types are age-checked; set from the borrower-type lookup (meta.ageApplies). */
  ageApplies: boolean;
  amount: Minor;
  /** Estimated installment of the new loan, monthly-equivalent. */
  newMonthlyInstallment: Minor;
  activeLoanCount: number;
  internalOverdue: Minor;
  bureau?: BureauReport;
  collateral: Collateral[];
  asOf: IsoDate;
  format: (minor: Minor) => string;
  /** Business borrower types are checked for operating tenure (borrower-type lookup meta.operatingTenureApplies). */
  operatingTenureApplies?: boolean;
  /** Outstanding principal on the borrower's other servicing loans (exposure cap). */
  existingExposure?: Minor;
  /** Score bands of the bureau profile that produced the report (risk band rule). */
  scoreBands?: ScoreBand[];
  /** Documents attached to the application (required loan documents rule). */
  loanDocuments?: BorrowerDocument[];
  /** Label for a document type code. */
  documentLabel?: (code: string) => string;
};

/** Band containing `score`, from the configured score bands. */
export function scoreBandFor(bands: ScoreBand[], score: number | undefined): ScoreBand | undefined {
  if (score === undefined) return undefined;
  return bands.find((b) => score >= b.min && score <= b.max);
}

/** Whether any configured rule needs a credit bureau report. */
export function bureauRulesApply(rules: EligibilityRules): boolean {
  return rules.bureauCheckRequired || rules.minBureauScore !== null || rules.maxBureauDefaults !== null || !!rules.minRiskBand;
}

/** Evaluates every configured eligibility rule and returns itemised Passed / Flagged / Failed results (PRD 4.2.2). */
export function evaluateEligibility(input: EligibilityInput): { results: EligibilityResult[]; overall: RuleOutcome } {
  const { rules, borrower, format } = input;
  const results: EligibilityResult[] = [];
  const add = (rule: string, label: string, outcome: RuleOutcome, detail: string) => results.push({ rule, label, outcome, detail });

  add(
    "KYC",
    "KYC status",
    borrower.kycStatus === "VERIFIED" ? "PASSED" : "FAILED",
    borrower.kycStatus === "VERIFIED" ? "Borrower KYC is verified" : `Borrower KYC status is ${borrower.kycStatus.toLowerCase()}`,
  );

  if (input.ageApplies && (rules.minAge !== null || rules.maxAge !== null)) {
    if (!borrower.dateOfBirth) add("AGE", "Borrower age", "FLAGGED", "Date of birth not captured");
    else {
      const age = yearsBetween(borrower.dateOfBirth, input.asOf);
      const ok = (rules.minAge === null || age >= rules.minAge) && (rules.maxAge === null || age <= rules.maxAge);
      add("AGE", "Borrower age", ok ? "PASSED" : "FAILED", `Age ${age}; allowed ${rules.minAge ?? "—"} to ${rules.maxAge ?? "—"}`);
    }
  }

  if (input.operatingTenureApplies && rules.minOperatingYears != null) {
    if (!borrower.operatingSince) add("OPERATING_TENURE", "Operating tenure", "FLAGGED", "Operating start date not captured");
    else {
      const years = yearsBetween(borrower.operatingSince, input.asOf);
      const ok = years >= rules.minOperatingYears;
      add("OPERATING_TENURE", "Operating tenure", ok ? "PASSED" : "FAILED", `Operating for ${years} year(s); minimum ${rules.minOperatingYears}`);
    }
  }

  if (rules.minMonthlyIncome !== null) {
    const ok = borrower.monthlyIncome >= rules.minMonthlyIncome;
    add("INCOME", "Minimum monthly income", ok ? "PASSED" : "FAILED", `Income ${format(borrower.monthlyIncome)}; minimum ${format(rules.minMonthlyIncome)}`);
  }

  if (rules.maxActiveLoans !== null) {
    const ok = input.activeLoanCount < rules.maxActiveLoans;
    add("ACTIVE_LOANS", "Maximum active loans", ok ? "PASSED" : "FAILED", `${input.activeLoanCount} active loan(s); maximum ${rules.maxActiveLoans}`);
  }

  add(
    "INTERNAL_ARREARS",
    "Internal arrears",
    input.internalOverdue > 0 ? "FAILED" : "PASSED",
    input.internalOverdue > 0 ? `Borrower has ${format(input.internalOverdue)} overdue on existing loans` : "No arrears on existing loans",
  );

  if (rules.maxDebtToIncome !== null) {
    const external = input.bureau?.status === "SUCCESS" ? (input.bureau.externalMonthlyObligation ?? 0) : 0;
    const obligations = borrower.monthlyObligations + external + input.newMonthlyInstallment;
    const dti = borrower.monthlyIncome > 0 ? (obligations / borrower.monthlyIncome) * 100 : Infinity;
    const ok = dti <= rules.maxDebtToIncome;
    add("DTI", "Debt-to-income ratio", ok ? "PASSED" : "FAILED", `DTI ${Number.isFinite(dti) ? dti.toFixed(1) : "∞"}%; maximum ${rules.maxDebtToIncome}%`);
  }

  if (rules.maxExposure != null) {
    const total = (input.existingExposure ?? 0) + input.amount;
    const ok = total <= rules.maxExposure;
    add("EXPOSURE", "Maximum total exposure", ok ? "PASSED" : "FAILED", `Total exposure ${format(total)} including this loan; maximum ${format(rules.maxExposure)}`);
  }

  if (bureauRulesApply(rules)) {
    const b = input.bureau;
    if (!b) {
      add("BUREAU", "Credit bureau check", rules.bureauCheckRequired ? "FLAGGED" : "PASSED", "No credit bureau report on file");
    } else if (b.status !== "SUCCESS") {
      add("BUREAU", "Credit bureau check", "FLAGGED", "Flagged - Manual Verification Required (bureau unavailable / pending retry)");
    } else {
      if (rules.minBureauScore !== null) {
        const ok = (b.score ?? 0) >= rules.minBureauScore;
        add(
          "BUREAU_SCORE",
          "Minimum credit bureau score",
          ok ? "PASSED" : "FAILED",
          ok ? `Credit score ${b.score} meets minimum of ${rules.minBureauScore}` : `Credit score ${b.score} is below required minimum of ${rules.minBureauScore}`,
        );
      }
      if (rules.maxBureauDefaults !== null) {
        const ok = (b.defaults ?? 0) <= rules.maxBureauDefaults;
        add("BUREAU_DEFAULTS", "Maximum bureau defaults", ok ? "PASSED" : "FAILED", `${b.defaults ?? 0} default(s) reported; maximum ${rules.maxBureauDefaults}`);
      }
      if (rules.minRiskBand) {
        const bands = input.scoreBands ?? [];
        const required = bands.find((x) => x.label === rules.minRiskBand);
        const band = scoreBandFor(bands, b.score);
        if (!required) add("BUREAU_BAND", "Minimum risk band", "FLAGGED", `Risk band "${rules.minRiskBand}" is not configured on the bureau profile`);
        else {
          const ok = !!band && band.min >= required.min;
          add("BUREAU_BAND", "Minimum risk band", ok ? "PASSED" : "FAILED", `Score ${b.score} is in band ${band?.label ?? "—"}; minimum band ${required.label}`);
        }
      }
    }
  }

  if (rules.collateralRequiredAbove !== null && input.amount > rules.collateralRequiredAbove) {
    const counted = input.collateral.filter((c) => c.verification === "VERIFIED" && (!rules.collateralLienRequired || c.lienStatus === "REGISTERED"));
    const verified = counted.reduce((a, c) => a + c.valuation, 0);
    const ratio = rules.collateralCoverageRatio ?? null;
    const needed = ratio === null ? 0 : Math.ceil((input.amount * ratio) / 100);
    const ok = verified > 0 && verified >= needed;
    const what = `${rules.collateralLienRequired ? "verified collateral with a registered lien" : "verified collateral"}${ratio === null ? "" : ` covering ${ratio}% of principal (${format(needed)})`}`;
    add(
      "COLLATERAL",
      "Collateral requirement",
      ok ? "PASSED" : "FLAGGED",
      ok ? `Collateral requirement satisfied: ${format(verified)} of ${what}` : `Requires ${what} for amounts above ${format(rules.collateralRequiredAbove)}; ${format(verified)} recorded`,
    );
  }

  const requiredDocs = rules.requiredLoanDocuments ?? [];
  if (requiredDocs.length) {
    const docs = input.loanDocuments ?? [];
    const missing = requiredDocs.filter((t) => !docs.some((d) => d.typeCode === t && d.status === "VERIFIED"));
    const label = input.documentLabel ?? ((c: string) => c);
    add("LOAN_DOCUMENTS", "Loan documents", missing.length ? "FLAGGED" : "PASSED", missing.length ? `Verified documents outstanding: ${missing.map(label).join(", ")}` : "All required loan documents verified");
  }

  const overall: RuleOutcome = results.some((r) => r.outcome === "FAILED") ? "FAILED" : results.some((r) => r.outcome === "FLAGGED") ? "FLAGGED" : "PASSED";
  return { results, overall };
}

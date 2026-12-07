import { yearsBetween } from "./dates";
import type { Borrower, BureauReport, Collateral, EligibilityResult, EligibilityRules, IsoDate, Minor, RuleOutcome } from "./types";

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
};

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

  if (rules.bureauCheckRequired || rules.minBureauScore !== null || rules.maxBureauDefaults !== null) {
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
    }
  }

  if (rules.collateralRequiredAbove !== null && input.amount > rules.collateralRequiredAbove) {
    const verified = input.collateral.filter((c) => c.verification === "VERIFIED").reduce((a, c) => a + c.valuation, 0);
    const ok = verified > 0;
    add(
      "COLLATERAL",
      "Collateral requirement",
      ok ? "PASSED" : "FLAGGED",
      ok ? `Verified collateral of ${format(verified)} recorded` : `Verified collateral required for amounts above ${format(rules.collateralRequiredAbove)}`,
    );
  }

  const overall: RuleOutcome = results.some((r) => r.outcome === "FAILED") ? "FAILED" : results.some((r) => r.outcome === "FLAGGED") ? "FLAGGED" : "PASSED";
  return { results, overall };
}

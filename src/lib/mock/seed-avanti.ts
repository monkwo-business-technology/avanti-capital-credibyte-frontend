/**
 * Avanti Capital Limited sample registers, transcribed verbatim from the customer's spreadsheets
 * (loan portfolio, investment portfolio, statement of comprehensive income / financial position).
 * Raw dates and tenors are kept as written; the importer resolves formats and records every inconsistency.
 */
import type { FinanceEntryInput, FixedAssetInput, LegacyInvestmentRow, LegacyLoanRow, PlacementInput } from "../domain/treasury";

/** Positions in the registers are taken over as at this date (month-end of the sample statements). */
export const AVANTI_CUTOVER_DATE = "2026-11-30";
/** Accounting period of the sample statements. */
export const AVANTI_PERIOD = "2026-11";

const N = (major: number) => Math.round(major * 100);

export const avantiLoanRegister: LegacyLoanRow[] = [
  { sn: "1", name: "CLASSIC AUTO", amount: N(65_000_000), loanDateRaw: "06/02/2026", tenorRaw: "6 months", monthlyRatePercent: 5, interestAmount: N(3_250_000), maturityRaw: "2/12,2026", instalment: N(14_083_334), status: "ok", principalBalance: N(32_500_000), phone: "8054762186", loanBalance: N(34_316_439), securityDeposit: N(3_250_000), accountOfficer: "SHERIFF" },
  { sn: "2", name: "ALSIEC LIMITED", amount: N(40_000_000), loanDateRaw: "23/7/2026", tenorRaw: "4 months", monthlyRatePercent: 4, interestAmount: N(1_600_000), maturityRaw: "23/11/2026", instalment: N(11_600_000), status: "ok", principalBalance: N(20_000_000), phone: "8034275123", loanBalance: N(21_367_672), securityDeposit: N(2_000_000), accountOfficer: "SEUN" },
  { sn: "3", name: "PENCOM NIGERIA", amount: N(52_000_000), loanDateRaw: "08/11/2026", tenorRaw: "4 months", monthlyRatePercent: 4, interestAmount: N(2_080_000), maturityRaw: "12/11/2026", instalment: N(15_080_000), status: "ok", principalBalance: N(26_000_000), phone: "8068877514", loanBalance: N(26_547_069), securityDeposit: N(2_600_000), accountOfficer: "AKINPELU" },
  { sn: "5", name: "ASEG MANAGEMENT LIMITED", amount: N(35_000_000), loanDateRaw: "14/8/2026", tenorRaw: "6 months", monthlyRatePercent: 5, interestAmount: N(1_750_000), maturityRaw: "14/2/2027", instalment: N(7_583_334), status: "ok", principalBalance: N(23_333_334), phone: "8064835422", loanBalance: N(23_621_006), securityDeposit: N(1_750_000), accountOfficer: "AKINPELU" },
  { sn: "6", name: "CHINOOL CAPITAL LIMITED", amount: N(60_000_000), loanDateRaw: "09/10/2026", tenorRaw: "5 nonths", monthlyRatePercent: 4, interestAmount: N(2_400_000), maturityRaw: "02/10/2027", instalment: N(14_400_000), status: "ok", principalBalance: N(48_000_000), phone: "8023423412", loanBalance: N(48_710_137), securityDeposit: N(3_000_000), accountOfficer: "SEUN" },
];

export const avantiInvestmentRegister: LegacyInvestmentRow[] = [
  { sn: "1", name: "FEMI BEYIOKU", investorType: "INDIVIDUAL", amount: N(75_000_000), effectiveRaw: "15/1/2026", tenorRaw: "12 months", annualRatePercent: 22, maturityRaw: "15/1/2027", monthlyInterest: N(1_375_000), accountOfficer: "SEUN" },
  { sn: "3", name: "ABITEC LIMITED", investorType: "CORPORATE", amount: N(60_000_000), effectiveRaw: "24/2/2026", tenorRaw: "12 months", annualRatePercent: 22, maturityRaw: "24/2/2027", monthlyInterest: N(1_100_000), accountOfficer: "SHERIFF" },
  { sn: "4", name: "SAMSON BEYIOKU", investorType: "INDIVIDUAL", amount: N(40_000_000), effectiveRaw: "18/3/2026", tenorRaw: "12 months", annualRatePercent: 22, maturityRaw: "18/3/2027", monthlyInterest: N(733_334), accountOfficer: "SHERIFF" },
  { sn: "6", name: "OLANIKE BEYIOKU", investorType: "INDIVIDUAL", amount: N(50_000_000), effectiveRaw: "24/3/2026", tenorRaw: "12 months", annualRatePercent: 22, maturityRaw: "24/3/2027", monthlyInterest: N(916_667), accountOfficer: "AKINPELU" },
];

/** Entries behind the sample statement of comprehensive income (Nov 2026) and financial position. */
export const avantiFinance: {
  entries: Omit<FinanceEntryInput, "period">[];
  placements: PlacementInput[];
  fixedAssets: FixedAssetInput[];
} = {
  entries: [
    { kind: "OTHER_INCOME", date: "2026-11-30", category: "PLACEMENT_INCOME", amount: N(200_000), description: "Placement incomes" },
    { kind: "EXPENSE", date: "2026-11-30", category: "STAFF_COST", amount: N(2_250_000), description: "Staff cost" },
    { kind: "EXPENSE", date: "2026-11-30", category: "DEPRECIATION", amount: N(210_000), description: "Depreciation" },
    { kind: "EXPENSE", date: "2026-11-30", category: "RENT", amount: N(250_000), description: "Rent" },
    { kind: "EXPENSE", date: "2026-11-30", category: "UTILITIES", amount: N(90_000), description: "Utilities" },
    { kind: "EXPENSE", date: "2026-11-30", category: "MISCELLANEOUS", amount: N(100_000), description: "Miscellaneous" },
    { kind: "BANK_BALANCE", date: "2026-11-30", category: "BANK", amount: N(24_650_000), description: "Bank balance per statement of financial position" },
  ],
  // Counterparty, rate and dates of the placements are not in the sample — to be confirmed by Avanti.
  placements: [{ institution: "TBC", amount: N(62_000_000), annualRate: 0, startDate: "2026-11-01", maturityDate: "2027-11-01" }],
  // Acquisition dates are not in the sample; useful lives follow the asset-category configuration.
  fixedAssets: [
    { name: "Office furniture & equipment", category: "FURNITURE_EQUIPMENT", cost: N(5_000_000), acquiredOn: "2026-01-01", usefulLifeMonths: 60 },
    { name: "Vehicle", category: "VEHICLE", cost: N(12_000_000), acquiredOn: "2026-01-01", usefulLifeMonths: 48 },
  ],
};

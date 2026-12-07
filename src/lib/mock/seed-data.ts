/**
 * Seed data, built by replaying real commands so every record, schedule, allocation and audit entry is
 * produced by the same rules the application uses.
 *
 * Profiles:
 *  - "avanti" (default): Avanti's loan and investment registers migrated at the cut-over date, the November 2026
 *    finance entries behind the sample statements, and a few origination-pipeline applications.
 *  - "demo-scenarios": additionally a set of illustrative servicing loans (delinquency, reversal, payoff, PTP).
 *    These are fictitious and change the portfolio totals and statements.
 */
import * as cmd from "../domain/commands";
import type { Ctx } from "../domain/commands";
import { payoffQuote } from "../domain/ledger";
import * as tr from "../domain/treasury";
import type { Borrower, Collateral, Db, IsoDate } from "../domain/types";
import { instantiateSteps } from "../domain/workflow";
import { AVANTI_CUTOVER_DATE, avantiFinance, avantiInvestmentRegister, avantiLoanRegister, AVANTI_PERIOD } from "./seed-avanti";
import { seedConfig, seedProducts, seedRoles, seedUsers } from "./seed-config";

export const DEMO_BUSINESS_DATE = "2026-12-03";
export type SeedProfile = "avanti" | "demo-scenarios";
const N = (major: number) => major * 100;

export function emptyDb(businessDate: IsoDate): Db {
  return {
    config: seedConfig(businessDate),
    roles: seedRoles(),
    users: seedUsers(),
    products: seedProducts("2026-01-05T08:00:00.000Z", "2026-01-01"),
    borrowers: [],
    bureauReports: [],
    loans: [],
    requests: [],
    audit: [],
    seq: {},
    investors: [],
    investments: [],
    placements: [],
    financeEntries: [],
    fixedAssets: [],
  };
}

export function seedDb(profile: SeedProfile = "avanti"): Db {
  const db = emptyDb("2026-01-05");
  let tick = 0;
  const as = <T,>(userId: string, date: IsoDate, fn: (ctx: Ctx) => T): T => {
    db.config.settings.businessDate = date;
    tick += 1;
    const base = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), 8, 0, 0);
    const actor = db.users.find((u) => u.id === userId)!;
    return fn({ db, actor, now: new Date(base + tick * 60_000).toISOString(), blocked: [] });
  };

  // -- Borrower helpers ---------------------------------------------------------
  type B = Omit<cmd.BorrowerInput, "type"> & { type?: string; verify?: boolean; docs?: string[] };
  const person = (name: string, primaryId: string, dob: string, income: number, obligations: number, employer: string, tier: string, extra: Partial<B> = {}): B => ({
    name,
    primaryId,
    dateOfBirth: dob,
    phone: `+234 80${primaryId.slice(-4)} ${primaryId.slice(-3)}1`,
    email: `${name.toLowerCase().replace(/[^a-z]+/g, ".")}@mail.example`,
    address: "Lagos, Nigeria",
    employer,
    monthlyIncome: N(income),
    monthlyObligations: N(obligations),
    riskTier: tier,
    ...extra,
  });
  const company = (name: string, primaryId: string, income: number, obligations: number, tier: string, extra: Partial<B> = {}): B => ({
    type: "BUSINESS",
    name,
    primaryId,
    phone: `+234 1 ${primaryId.slice(-4)} 220`,
    email: `finance@${name.toLowerCase().split(" ")[0]}.example`,
    address: "Abuja, Nigeria",
    monthlyIncome: N(income),
    monthlyObligations: N(obligations),
    riskTier: tier,
    ...extra,
  });
  const register = (date: IsoDate, b: B): Borrower => {
    const { verify = true, docs, type = "INDIVIDUAL", ...input } = b;
    const id = as("u_lo", date, (ctx) => cmd.createBorrower(ctx, { ...input, type }).id!);
    for (const t of docs ?? cmd.requiredDocuments(db.config, type)) {
      as("u_lo", date, (ctx) => cmd.uploadBorrowerDocument(ctx, id, { typeCode: t, fileName: `${t.toLowerCase()}_${input.primaryId}.pdf`, size: 180_000 + t.length * 9_731 }));
    }
    if (verify) {
      const borrower = db.borrowers.find((x) => x.id === id)!;
      for (const d of borrower.documents) as("u_lo2", date, (ctx) => cmd.setDocumentStatus(ctx, id, d.id, "VERIFIED"));
    }
    return db.borrowers.find((x) => x.id === id)!;
  };

  // -- Origination helper ---------------------------------------------------------
  type Stop = "DRAFT" | "SUBMITTED" | "UNDER_REVIEW" | "APPROVED" | "ACTIVE";
  const originate = (
    b: Borrower,
    productId: string,
    amount: number,
    tenure: number,
    purpose: string,
    applyOn: IsoDate,
    opts: { stopAt?: Stop; disburseOn?: IsoDate; collateral?: Omit<Collateral, "id">[]; approver?: string } = {},
  ) => {
    const stopAt = opts.stopAt ?? "ACTIVE";
    const id = as("u_lo", applyOn, (ctx) => cmd.createApplication(ctx, { borrowerId: b.id, productId, amount: N(amount), tenure, purpose }, false).id!);
    for (const c of opts.collateral ?? []) as("u_lo", applyOn, (ctx) => cmd.addCollateral(ctx, id, c));
    if (stopAt === "DRAFT") return id;
    as("u_lo", applyOn, (ctx) => cmd.submitApplication(ctx, id));
    if (stopAt === "SUBMITTED") return id;
    as("u_ca", applyOn, (ctx) => cmd.startReview(ctx, id));
    if (stopAt === "UNDER_REVIEW") return id;
    const notes = "Within policy; standard conditions apply.";
    if (opts.approver) {
      as(opts.approver, applyOn, (ctx) => cmd.decideApplication(ctx, id, { outcome: "APPROVED", notes }));
    } else {
      // Loan approval workflow: credit analysis recommends when a higher step applies (by amount) and the Head of
      // Credit approves; otherwise credit analysis is the final step and approves itself.
      const workflow = db.config.workflows.find((w) => w.action === "LOAN_APPROVAL")!;
      const escalates = instantiateSteps(workflow, { amount, tenure }, `${applyOn}T08:00:00.000Z`).filter((s) => s.status !== "skipped").length > 1;
      if (escalates) {
        as("u_ca", applyOn, (ctx) => cmd.decideApplication(ctx, id, { outcome: "RECOMMENDED", notes }));
        as("u_hoc", applyOn, (ctx) => cmd.decideApplication(ctx, id, { outcome: "APPROVED", notes }));
      } else {
        as("u_ca", applyOn, (ctx) => cmd.decideApplication(ctx, id, { outcome: "APPROVED", notes }));
      }
    }
    if (stopAt === "APPROVED") return id;
    const date = opts.disburseOn ?? applyOn;
    as("u_ops", date, (ctx) =>
      cmd.disburse(ctx, id, { date, channel: "BANK_TRANSFER", accountRef: `0${b.primaryId.replace(/\D/g, "").padStart(9, "1")}`, reference: `TXN-${date.replace(/-/g, "").slice(2)}${db.loans.length}` }),
    );
    return id;
  };

  // -- Illustrative servicing loans (demo-scenarios profile only) ----------------------
  const demo = profile === "demo-scenarios" ? seedDemoServicing() : null;

  function seedDemoServicing() {
    const chinedu = register("2026-06-20", person("Chinedu Okeke", "ID-100201", "1988-04-12", 450_000, 40_000, "Zenith Logistics", "A"));
    const amina = register("2026-08-18", person("Amina Yusuf", "ID-100202", "1992-09-03", 220_000, 20_000, "Kaduna State Teaching Service", "B"));
    const olumide = register("2026-02-25", person("Olumide Adebayo", "ID-100203", "1985-01-27", 600_000, 80_000, "Adebayo & Sons Motors", "C"));
    const yakubu = register("2026-04-01", person("Yakubu Danjuma", "ID-100209", "1979-08-08", 900_000, 60_000, "Plateau Mining Co.", "A"));
    const esther = register("2026-08-25", person("Esther Adewale", "ID-100210", "1991-02-14", 300_000, 25_000, "Ibadan Polytechnic", "B"));
    const sunrise = register("2026-05-20", company("Sunrise Agro Ventures Ltd", "RC-778812", 4_500_000, 600_000, "B"));
    const lagosFresh = register("2026-07-28", company("Lagos Fresh Foods Ltd", "RC-554433", 2_800_000, 450_000, "B"));

    let payRef = 400;
    const payInstallments = (loanId: string, count: number, offsetDays = -1, method = "BANK_TRANSFER") => {
      for (let k = 0; k < count; k++) {
        const loan = db.loans.find((l) => l.id === loanId)!;
        const inst = cmd.activeSchedule(loan)!.installments[k];
        const date = shift(inst.dueDate, offsetDays);
        db.config.settings.businessDate = date;
        const amount = cmd.positionOf(db, loan, date)!.installments[k].outstanding;
        if (amount <= 0) continue;
        as("u_ops", date, (ctx) => cmd.postRepayment(ctx, loanId, { date, amount, method, reference: `PAY-${++payRef}` }));
      }
    };
    const pay = (loanId: string, date: IsoDate, amount: number, reference = `PAY-${++payRef}`, method = "BANK_TRANSFER") =>
      as("u_ops", date, (ctx) => cmd.postRepayment(ctx, loanId, { date, amount: N(amount), method, reference }));

    const olumideLoan = originate(olumide, "prd_pers", 500_000, 12, "ASSET_PURCHASE", "2026-03-05", {
      disburseOn: "2026-03-10",
      collateral: [{ typeCode: "VEHICLE", description: "Toyota Corolla 2018 (LND-482-AA)", valuation: N(4_500_000), lienStatus: "REGISTERED", verification: "VERIFIED" }],
    });
    payInstallments(olumideLoan, 4, -2);

    const yakubuLoan = originate(yakubu, "prd_pers", 400_000, 12, "HOME_IMPROVEMENT", "2026-04-08", {
      disburseOn: "2026-04-10",
      collateral: [{ typeCode: "REAL_ESTATE", description: "Plot 14, Rayfield, Jos", valuation: N(12_000_000), lienStatus: "REGISTERED", verification: "VERIFIED" }],
    });
    payInstallments(yakubuLoan, 5, -3);
    {
      const loan = db.loans.find((l) => l.id === yakubuLoan)!;
      const date = "2026-10-02";
      db.config.settings.businessDate = date;
      const quote = payoffQuote(cmd.activeSchedule(loan)!, cmd.positionOf(db, loan, date)!.installments, date, db.config.settings.roundingMode).total;
      as("u_ops", date, (ctx) => cmd.postRepayment(ctx, yakubuLoan, { date, amount: quote, method: "BANK_TRANSFER", reference: "PAY-900", kind: "PAYOFF" }));
    }

    const sunriseLoan = originate(sunrise, "prd_sme", 3_000_000, 12, "WORKING_CAPITAL", "2026-06-01", {
      disburseOn: "2026-06-05",
      collateral: [{ typeCode: "EQUIPMENT", description: "2 x Mahindra tractors", valuation: N(8_000_000), lienStatus: "REGISTERED", verification: "VERIFIED" }],
    });
    payInstallments(sunriseLoan, 5, -1);

    const chineduLoan = originate(chinedu, "prd_pers", 300_000, 6, "EDUCATION", "2026-07-10", {
      disburseOn: "2026-07-15",
      collateral: [{ typeCode: "GUARANTEE", description: "Guarantee — Zenith Logistics HR", valuation: N(600_000), lienStatus: "NONE", verification: "VERIFIED" }],
    });
    payInstallments(chineduLoan, 4, -1);

    const lagosLoan = originate(lagosFresh, "prd_sme", 2_000_000, 6, "WORKING_CAPITAL", "2026-08-01", { disburseOn: "2026-08-05" });
    payInstallments(lagosLoan, 2, 0);
    pay(lagosLoan, "2026-11-08", 150_000);

    const aminaLoan = originate(amina, "prd_pers", 120_000, 6, "MEDICAL", "2026-08-28", { disburseOn: "2026-09-01" });
    payInstallments(aminaLoan, 1, -1);

    const estherLoan = originate(esther, "prd_sal", 150_000, 4, "PERSONAL", "2026-09-01", { disburseOn: "2026-09-03" });
    payInstallments(estherLoan, 2, 0);
    pay(estherLoan, "2026-11-03", 40_000, "PAY-502", "DIRECT_DEBIT");
    as("u_ops", "2026-11-06", (ctx) => {
      const r = db.loans.find((l) => l.id === estherLoan)!.repayments.find((x) => x.reference === "PAY-502")!;
      return cmd.reverseRepayment(ctx, estherLoan, r.id, "Returned check / bounce — direct debit returned unpaid");
    });
    pay(estherLoan, "2026-11-10", 41_000, "PAY-503");
    return { olumideLoan, lagosLoan, aminaLoan };
  }

  // -- Origination pipeline (not disbursed: no effect on balances) ---------------------------
  const ngozi = register("2026-11-20", person("Ngozi Obi", "ID-998877", "1990-07-19", 380_000, 30_000, "First Health Clinics", "A"));
  const kelechi = register("2026-11-18", person("Kelechi Nwankwo", "ID-100205", "1983-11-02", 1_200_000, 150_000, "Nwankwo Engineering", "A"));
  const halima = register("2026-11-24", person("Halima Sani", "ID-100206", "1995-03-15", 160_000, 35_000, "Sahel Retail", "C"));
  const femi = register("2026-11-28", person("Femi Ogunleye", "ID-100207", "1998-12-30", 140_000, 10_000, "Freelance designer", "B", { verify: false }));
  const blessing = register("2026-11-10", person("Blessing Okon", "ID-100208", "1993-05-21", 260_000, 15_000, "Calabar Port Services", "B"));
  register("2026-12-01", company("Kano Textiles Ltd", "RC-112299", 3_100_000, 300_000, "B", { verify: false, docs: ["CAC_CERT", "BANK_STATEMENT"] }));

  originate(blessing, "prd_pers", 100_000, 6, "PERSONAL", "2026-11-25", { stopAt: "APPROVED", approver: "u_ca" });
  originate(ngozi, "prd_pers", 300_000, 12, "HOME_IMPROVEMENT", "2026-12-01", {
    stopAt: "UNDER_REVIEW",
    collateral: [{ typeCode: "VEHICLE", description: "Honda CR-V 2016 (ABJ-221-KL)", valuation: N(400_000), lienStatus: "PENDING", verification: "VERIFIED" }],
  });
  originate(kelechi, "prd_pers", 750_000, 18, "ASSET_PURCHASE", "2026-12-02", {
    stopAt: "UNDER_REVIEW",
    collateral: [{ typeCode: "REAL_ESTATE", description: "Flat 3B, Lekki Phase 1", valuation: N(1_200_000), lienStatus: "PENDING", verification: "VERIFIED" }],
  });
  originate(halima, "prd_pers", 200_000, 6, "PERSONAL", "2026-12-02", { stopAt: "SUBMITTED" });
  originate(femi, "prd_sal", 60_000, 3, "PERSONAL", "2026-12-02", { stopAt: "DRAFT" });

  // -- Avanti registers migrated at cut-over ---------------------------------------------------
  seedAvanti(db, as);

  // -- Bring everything to the business date -----------------------------------------------------
  as("u_sys", DEMO_BUSINESS_DATE, (ctx) => cmd.setBusinessDate(ctx, DEMO_BUSINESS_DATE));
  if (demo) {
    as("u_col", DEMO_BUSINESS_DATE, (ctx) => cmd.logCollectionActivity(ctx, demo.aminaLoan, { channel: "CALL", notes: "Borrower confirmed salary delay; will pay after month end.", nextFollowUp: "2026-12-10" }));
    as("u_col", DEMO_BUSINESS_DATE, (ctx) => cmd.logCollectionActivity(ctx, demo.lagosLoan, { channel: "VISIT", notes: "Met finance manager at Ikeja warehouse; cash-flow gap from delayed receivables.", nextFollowUp: "2026-12-08" }));
    as("u_col", DEMO_BUSINESS_DATE, (ctx) => cmd.recordPromise(ctx, demo.lagosLoan, { amount: N(200_000), promiseDate: "2026-12-15" }));
    as("u_col", DEMO_BUSINESS_DATE, (ctx) => cmd.logCollectionActivity(ctx, demo.olumideLoan, { channel: "NOTICE", notes: "Final demand notice issued; vehicle recovery under consideration." }));
    as("u_lo", DEMO_BUSINESS_DATE, (ctx) => {
      const pos = cmd.positionOf(db, db.loans.find((l) => l.id === demo.lagosLoan)!)!;
      return pos.penaltyOutstanding > 0 ? cmd.requestPenaltyWaiver(ctx, demo.lagosLoan, pos.penaltyOutstanding, "Goodwill — first delinquency in 4 years of relationship") : undefined;
    });
  }
  as("u_admin", DEMO_BUSINESS_DATE, (ctx) => cmd.activateProduct(ctx, "prd_agri"));

  db.config.settings.businessDate = DEMO_BUSINESS_DATE;
  return db;
}

/** Imports Avanti's loan and investment registers and the finance entries behind the sample statements. */
export function seedAvanti(db: Db, as: <T>(userId: string, date: IsoDate, fn: (ctx: Ctx) => T) => T) {
  const cut = AVANTI_CUTOVER_DATE;
  for (const row of avantiLoanRegister) as("u_sys", cut, (ctx) => tr.importLegacyLoan(ctx, row, { source: "Loan portfolio register", cutoverDate: cut, productId: "prd_corp" }));
  for (const row of avantiInvestmentRegister) {
    const id = as("u_sys", cut, (ctx) => tr.importLegacyInvestment(ctx, row, { source: "Investment portfolio register", payoutFrequency: "MONTHLY" }).id!);
    as("u_sys", cut, (ctx) => tr.markPayoutsPaidThrough(ctx, id, cut, "MIG"));
  }
  const f = avantiFinance;
  for (const e of f.entries) as("u_sys", cut, (ctx) => tr.recordFinanceEntry(ctx, { ...e, period: AVANTI_PERIOD }));
  for (const p of f.placements) as("u_sys", cut, (ctx) => tr.recordPlacement(ctx, p));
  for (const a of f.fixedAssets) as("u_sys", cut, (ctx) => tr.recordFixedAsset(ctx, a));
}

function shift(date: IsoDate, days: number): IsoDate {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

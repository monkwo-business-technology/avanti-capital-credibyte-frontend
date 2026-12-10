/**
 * Seed data, built by replaying real commands so every record, schedule, allocation and audit entry is
 * produced by the same rules the application uses.
 *
 * The application seeds no sign-in accounts besides the System Administrator (`u_sys`): Avanti's loan and investment
 * registers are migrated at the cut-over date by that account, with the November 2026 finance entries behind the
 * sample statements. Test personas and illustrative pipelines live in `testing-fixtures.ts` (tests only).
 */
import * as cmd from "../domain/commands";
import type { Ctx } from "../domain/commands";
import * as tr from "../domain/treasury";
import type { Db, IsoDate } from "../domain/types";
import { AVANTI_CUTOVER_DATE, avantiFinance, avantiInvestmentRegister, avantiLoanRegister, AVANTI_PERIOD } from "./seed-avanti";
import { seedConfig, seedProducts, seedRoles, seedUsers } from "./seed-config";

export const DEMO_BUSINESS_DATE = "2026-12-03";
/** The seeded System Administrator: runs migrations and creates every other account. */
export const SYSTEM_ADMIN_ID = "u_sys";

/** Runs a command as `userId` on `date`, with deterministic, strictly increasing timestamps. */
export type Replay = <T>(userId: string, date: IsoDate, fn: (ctx: Ctx) => T) => T;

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

export function replayer(db: Db): Replay {
  let tick = 0;
  return (userId, date, fn) => {
    db.config.settings.businessDate = date;
    tick += 1;
    const base = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)), 8, 0, 0);
    const actor = db.users.find((u) => u.id === userId);
    if (!actor) throw new Error(`Seed actor "${userId}" does not exist.`);
    return fn({ db, actor, now: new Date(base + tick * 60_000).toISOString(), blocked: [] });
  };
}

/** Reference data + Avanti's migrated registers, brought to the business date. One account: the System Administrator. */
export function seedDb(): Db {
  const db = emptyDb("2026-01-05");
  const as = replayer(db);
  seedAvanti(db, as);
  as(SYSTEM_ADMIN_ID, DEMO_BUSINESS_DATE, (ctx) => cmd.setBusinessDate(ctx, DEMO_BUSINESS_DATE));
  db.config.settings.businessDate = DEMO_BUSINESS_DATE;
  return db;
}

/** Imports Avanti's loan and investment registers and the finance entries behind the sample statements. */
export function seedAvanti(db: Db, as: Replay) {
  const cut = AVANTI_CUTOVER_DATE;
  const sys = SYSTEM_ADMIN_ID;
  for (const row of avantiLoanRegister) as(sys, cut, (ctx) => tr.importLegacyLoan(ctx, row, { source: "Loan portfolio register", cutoverDate: cut, productId: "prd_corp" }));
  for (const row of avantiInvestmentRegister) {
    const id = as(sys, cut, (ctx) => tr.importLegacyInvestment(ctx, row, { source: "Investment portfolio register", payoutFrequency: "MONTHLY" }).id!);
    as(sys, cut, (ctx) => tr.markPayoutsPaidThrough(ctx, id, cut, "MIG"));
  }
  const f = avantiFinance;
  for (const e of f.entries) as(sys, cut, (ctx) => tr.recordFinanceEntry(ctx, { ...e, period: AVANTI_PERIOD }));
  for (const p of f.placements) as(sys, cut, (ctx) => tr.recordPlacement(ctx, p));
  for (const a of f.fixedAssets) as(sys, cut, (ctx) => tr.recordFixedAsset(ctx, a));
}

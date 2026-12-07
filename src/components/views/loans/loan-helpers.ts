import { computePosition } from "@/lib/domain/ledger";
import type { Db, Loan, Schedule } from "@/lib/domain/types";

/** Ledger position of a loan against a given (possibly superseded) schedule version, as of the business date. */
export function computePositionForSchedule(db: Db, loan: Loan, schedule: Schedule) {
  return computePosition(schedule, loan.repayments, {
    waterfall: loan.terms.waterfall,
    gracePeriodDays: loan.terms.gracePeriodDays,
    asOf: db.config.settings.businessDate,
    roundingMode: db.config.settings.roundingMode,
  });
}

/**
 * Dashboard drill-down: the records behind each plotted dashboard figure. Every breakdown applies the same rules as
 * portfolioSummary, so its total equals the figure that was clicked. Which figures a role may open is configuration
 * (one permission per dashboard widget, see Roles & Permissions); the API checks it before computing.
 */
import { agingBucketFor, DomainError, isServicing, positionOf } from "./commands";
import type { Db, Loan } from "./types";

/** Dashboard widgets that can be drilled into, each guarded by its own permission. */
export const drilldownWidgets = ["kpis", "monthly", "status", "aging", "queues"] as const;
export type DrilldownWidget = (typeof drilldownWidgets)[number];

export const drilldownPermission: Record<DrilldownWidget, string> = {
  kpis: "dashboard.drilldown.kpis",
  monthly: "dashboard.drilldown.monthly",
  status: "dashboard.drilldown.status",
  aging: "dashboard.drilldown.aging",
  queues: "dashboard.drilldown.queues",
};

/** KPI tiles (widget "kpis"). */
export const drilldownKpis = ["totalDisbursed", "outstandingPrincipal", "portfolioAtRisk", "income"] as const;
/** Work queue rows (widget "queues"). */
export const drilldownQueues = ["underwriting", "awaitingDisbursement", "delinquent", "approvals"] as const;
/** Series of the monthly disbursements vs collections chart (widget "monthly"). */
export const drilldownMonthlySeries = ["disbursed", "collected"] as const;

/**
 * One clicked figure. `key` is the KPI, loan status, aging bucket code, work queue, or month (YYYY-MM) for "monthly",
 * where `series` picks disbursed or collected.
 */
export type DrilldownRequest = { widget: DrilldownWidget; key: string; series?: string };

export type DrilldownColumnKind = "text" | "money" | "number" | "date" | "dateTime" | "loanStatus";
export type DrilldownColumn = { key: string; label: string; kind: DrilldownColumnKind };
/** `loanId` links the row to its loan. */
export type DrilldownRow = { id: string; loanId?: string; cells: Record<string, string | number | null> };

export type Drilldown = {
  title: string;
  description: string;
  columns: DrilldownColumn[];
  rows: DrilldownRow[];
  /** Column totals (money and number columns); the figure that was clicked is among them. */
  totals: Record<string, number>;
};

const col = (key: string, label: string, kind: DrilldownColumnKind = "text"): DrilldownColumn => ({ key, label, kind });
const loanCol = col("loan", "Loan");
const borrowerCol = col("borrower", "Borrower");

function build(title: string, description: string, columns: DrilldownColumn[], rows: DrilldownRow[]): Drilldown {
  const totals: Record<string, number> = {};
  for (const c of columns.filter((x) => x.kind === "money" || x.kind === "number")) {
    totals[c.key] = rows.reduce((sum, r) => sum + (typeof r.cells[c.key] === "number" ? (r.cells[c.key] as number) : 0), 0);
  }
  return { title, description, columns, rows, totals };
}

function loanCells(db: Db, loan: Loan): Record<string, string> {
  return { loan: loan.ref, borrower: db.borrowers.find((b) => b.id === loan.borrowerId)?.name ?? "" };
}

/** Loans in servicing with a ledger position, as portfolioSummary counts them. */
function servicingPositions(db: Db) {
  return db.loans.filter(isServicing).flatMap((loan) => {
    const pos = positionOf(db, loan);
    return pos ? [{ loan, pos }] : [];
  });
}

function positionRows(db: Db, items: ReturnType<typeof servicingPositions>): DrilldownRow[] {
  return items
    .sort((a, b) => b.pos.principalOutstanding - a.pos.principalOutstanding)
    .map(({ loan, pos }) => ({
      id: loan.id,
      loanId: loan.id,
      cells: { ...loanCells(db, loan), status: loan.status, dpd: pos.maxDpd, principal: pos.principalOutstanding, overdue: pos.overdueAmount },
    }));
}

const positionColumns = [loanCol, borrowerCol, col("status", "Status", "loanStatus"), col("dpd", "DPD", "number"), col("principal", "Principal outstanding", "money"), col("overdue", "Overdue", "money")];

function disbursementRows(db: Db, loans: Loan[]): DrilldownRow[] {
  return loans
    .filter((l) => l.disbursement)
    .sort((a, b) => b.disbursement!.date.localeCompare(a.disbursement!.date))
    .map((l) => ({ id: l.id, loanId: l.id, cells: { ...loanCells(db, l), date: l.disbursement!.date, gross: l.disbursement!.gross, fees: l.disbursement!.fees, net: l.disbursement!.net } }));
}

const disbursementColumns = [loanCol, borrowerCol, col("date", "Disbursed on", "date"), col("gross", "Gross amount", "money"), col("fees", "Upfront fees", "money"), col("net", "Net paid out", "money")];

function kpi(db: Db, key: string): Drilldown {
  switch (key) {
    case "totalDisbursed":
      return build("Total disbursed", "Every disbursed loan and its gross disbursement.", disbursementColumns, disbursementRows(db, db.loans));
    case "outstandingPrincipal":
      return build("Outstanding principal", "Loans in servicing and their principal outstanding.", positionColumns, positionRows(db, servicingPositions(db)));
    case "portfolioAtRisk":
      return build(
        "Portfolio at risk",
        "Loans in servicing with any days past due; their principal outstanding is the portfolio at risk.",
        positionColumns,
        positionRows(db, servicingPositions(db).filter((x) => x.pos.maxDpd > 0)),
      );
    case "income": {
      const rows = db.loans.flatMap((l): DrilldownRow[] => {
        const posted = l.repayments.filter((r) => r.status === "POSTED");
        const sum = (k: "interest" | "fee" | "penalty") => posted.reduce((a, r) => a + r.allocation[k], 0);
        const upfront = l.disbursement?.fees ?? 0;
        const interest = sum("interest");
        const fees = sum("fee");
        const penalties = sum("penalty");
        if (!interest && !fees && !upfront && !penalties) return [];
        return [{ id: l.id, loanId: l.id, cells: { ...loanCells(db, l), interest, fees, upfront, total: interest + fees + upfront, penalties } }];
      });
      return build(
        "Interest & fees collected",
        "Interest and fees from posted repayments plus upfront fees, per loan. Penalties are shown separately and not included in the total.",
        [loanCol, borrowerCol, col("interest", "Interest", "money"), col("fees", "Fees", "money"), col("upfront", "Upfront fees", "money"), col("total", "Total", "money"), col("penalties", "Penalties", "money")],
        rows.sort((a, b) => (b.cells.total as number) - (a.cells.total as number)),
      );
    }
  }
  throw new DomainError(`Unknown dashboard figure "${key}".`);
}

function monthly(db: Db, month: string, series: string | undefined): Drilldown {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new DomainError(`Unknown month "${month}".`);
  if (series === "disbursed") {
    return build(`Disbursed in ${month}`, "Loans disbursed in the month and their gross disbursement.", disbursementColumns, disbursementRows(db, db.loans.filter((l) => l.disbursement?.date.slice(0, 7) === month)));
  }
  if (series === "collected") {
    const rows = db.loans.flatMap((l) =>
      l.repayments
        .filter((r) => r.status === "POSTED" && r.date.slice(0, 7) === month)
        .map((r): DrilldownRow => ({
          id: r.id,
          loanId: l.id,
          cells: { date: r.date, reference: r.reference, ...loanCells(db, l), amount: r.amount, principal: r.allocation.principal, interest: r.allocation.interest, fees: r.allocation.fee, penalties: r.allocation.penalty },
        })),
    );
    return build(
      `Collected in ${month}`,
      "Repayments posted in the month and how each was allocated.",
      [col("date", "Date", "date"), col("reference", "Reference"), loanCol, borrowerCol, col("amount", "Amount", "money"), col("principal", "Principal", "money"), col("interest", "Interest", "money"), col("fees", "Fees", "money"), col("penalties", "Penalties", "money")],
      rows.sort((a, b) => String(b.cells.date).localeCompare(String(a.cells.date))),
    );
  }
  throw new DomainError(`Unknown series "${series ?? ""}".`);
}

function byStatus(db: Db, status: string): Drilldown {
  const rows = db.loans
    .filter((l) => l.status === status)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((l): DrilldownRow => ({
      id: l.id,
      loanId: l.id,
      cells: { ...loanCells(db, l), product: l.productName, requested: l.requestedAmount, approved: l.approvedAmount ?? null, created: l.createdAt },
    }));
  return build(
    "Loans by status",
    "Loans currently in this status.",
    [loanCol, borrowerCol, col("product", "Product"), col("requested", "Requested", "money"), col("approved", "Approved", "money"), col("created", "Created", "dateTime")],
    rows,
  );
}

function aging(db: Db, code: string): Drilldown {
  const bucket = db.config.agingBuckets.find((b) => b.code === code);
  if (!bucket) throw new DomainError(`Unknown aging bucket "${code}".`);
  return build(
    bucket.label,
    "Loans in servicing whose days past due fall in this aging bucket.",
    positionColumns,
    positionRows(db, servicingPositions(db).filter((x) => agingBucketFor(db.config, x.pos.maxDpd)?.code === code)),
  );
}

function queue(db: Db, key: string): Drilldown {
  switch (key) {
    case "underwriting": {
      const rows = db.loans
        .filter((l) => ["SUBMITTED", "UNDER_REVIEW"].includes(l.status))
        .map((l): DrilldownRow => ({ id: l.id, loanId: l.id, cells: { ...loanCells(db, l), status: l.status, product: l.productName, submitted: l.submittedAt ?? null, requested: l.requestedAmount } }));
      return build(
        "Applications in underwriting",
        "Submitted applications and applications under review.",
        [loanCol, borrowerCol, col("status", "Status", "loanStatus"), col("product", "Product"), col("submitted", "Submitted", "dateTime"), col("requested", "Requested", "money")],
        rows,
      );
    }
    case "awaitingDisbursement": {
      const rows = db.loans
        .filter((l) => l.status === "APPROVED")
        .map((l): DrilldownRow => ({ id: l.id, loanId: l.id, cells: { ...loanCells(db, l), product: l.productName, approved: l.approvedAmount ?? 0 } }));
      return build("Approved, awaiting disbursement", "Approved loans not yet disbursed.", [loanCol, borrowerCol, col("product", "Product"), col("approved", "Approved", "money")], rows);
    }
    case "delinquent":
      return build(
        "Delinquent loans",
        "Loans in servicing that are past due, with their overdue amounts.",
        positionColumns,
        positionRows(db, servicingPositions(db).filter((x) => x.pos.overdueAmount > 0)),
      );
    case "approvals": {
      const rows = db.requests
        .filter((r) => r.status === "PENDING")
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((r): DrilldownRow => ({ id: r.id, loanId: r.entityType === "Loan" ? r.entityId : undefined, cells: { summary: r.summary, entity: r.entityLabel, maker: r.makerName, created: r.createdAt } }));
      return build("Maker-checker approvals", "Requests waiting for a checker's decision.", [col("summary", "Request"), col("entity", "Record"), col("maker", "Requested by"), col("created", "Requested", "dateTime")], rows);
    }
  }
  throw new DomainError(`Unknown work queue "${key}".`);
}

/** The records behind one dashboard figure. Permission checks are the caller's (drilldownPermission). */
export function dashboardDrilldown(db: Db, req: DrilldownRequest): Drilldown {
  switch (req.widget) {
    case "kpis":
      return kpi(db, req.key);
    case "monthly":
      return monthly(db, req.key, req.series);
    case "status":
      return byStatus(db, req.key);
    case "aging":
      return aging(db, req.key);
    case "queues":
      return queue(db, req.key);
  }
  throw new DomainError(`Unknown dashboard widget "${String(req.widget)}".`);
}

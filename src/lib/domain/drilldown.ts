/**
 * Drill-down: the records behind each plotted figure on the dashboard and the portfolio report. Every breakdown
 * applies the same rules as portfolioSummary, so its total equals the figure that was clicked. Which figures a role may
 * open is configuration (one permission per widget and page, see Roles & Permissions); the API checks it before
 * computing.
 */
import { agingBucketFor, DomainError, isServicing, positionOf } from "./commands";
import type { Db, Loan } from "./types";

/** Widgets that can be drilled into, each guarded by its own permission per page. */
export const drilldownWidgets = ["kpis", "monthly", "status", "aging", "queues"] as const;
export type DrilldownWidget = (typeof drilldownWidgets)[number];

/** Dashboard widget permissions. */
export const drilldownPermission: Record<DrilldownWidget, string> = {
  kpis: "dashboard.drilldown.kpis",
  monthly: "dashboard.drilldown.monthly",
  status: "dashboard.drilldown.status",
  aging: "dashboard.drilldown.aging",
  queues: "dashboard.drilldown.queues",
};

/** Portfolio report (Reports → Portfolio summary) widget permissions; the report has no work queues. */
export const reportDrilldownPermission: Partial<Record<DrilldownWidget, string>> = {
  kpis: "reports.drilldown.kpis",
  status: "reports.drilldown.status",
  aging: "reports.drilldown.aging",
  monthly: "reports.drilldown.monthly",
};

/**
 * Pages offering drill-down: the permission needed to see the page and the per-widget permissions. The API path is
 * /reports/{page}/drilldown/{widget}.
 */
export const drilldownPages = {
  dashboard: { pagePermission: "dashboard.view", widgets: drilldownPermission as Partial<Record<DrilldownWidget, string>> },
  portfolio: { pagePermission: "reports.view", widgets: reportDrilldownPermission },
} as const;
export type DrilldownPage = keyof typeof drilldownPages;

/** Every drill-down permission across pages. */
export const allDrilldownPermissions: string[] = Object.values(drilldownPages).flatMap((p) => Object.values(p.widgets) as string[]);

/**
 * KPI tiles (widget "kpis"). The dashboard shows the first four; the portfolio report also shows overdue, collected
 * interest, fees and penalties, and written off.
 */
export const drilldownKpis = ["totalDisbursed", "outstandingPrincipal", "portfolioAtRisk", "income", "overdue", "interestCollected", "feesCollected", "penaltiesCollected", "writtenOff"] as const;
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
    case "overdue":
      return build("Total overdue", "Loans in servicing with an overdue amount, and their principal outstanding.", positionColumns, positionRows(db, servicingPositions(db).filter((x) => x.pos.overdueAmount > 0)));
    case "interestCollected":
      return collected(db, "Interest collected", "Interest and principal from posted repayments, per loan.", [col("interest", "Interest", "money"), col("principal", "Principal", "money")], (s) => ({ interest: s.interest, principal: s.principal }), "interest");
    case "feesCollected":
      return collected(db, "Fees collected", "Fees from posted repayments plus upfront fees deducted at disbursement, per loan.", [col("fees", "Fees", "money"), col("upfront", "Upfront fees", "money"), col("total", "Total", "money")], (s) => ({ fees: s.fee, upfront: s.upfront, total: s.fee + s.upfront }), "total");
    case "penaltiesCollected":
      return collected(db, "Penalties collected", "Late-payment penalties from posted repayments, per loan.", [col("penalties", "Penalties", "money")], (s) => ({ penalties: s.penalty }), "penalties");
    case "writtenOff": {
      const rows = db.loans
        .filter((l) => l.writeOff)
        .map((l): DrilldownRow => ({ id: l.id, loanId: l.id, cells: { ...loanCells(db, l), date: l.writeOff!.at, reason: l.writeOff!.reason, principal: l.writeOff!.principal } }));
      return build("Written off", "Loans written off and the principal written off.", [loanCol, borrowerCol, col("date", "Written off", "dateTime"), col("reason", "Reason"), col("principal", "Principal written off", "money")], rows.sort((a, b) => String(b.cells.date).localeCompare(String(a.cells.date))));
    }
  }
  throw new DomainError(`Unknown figure "${key}".`);
}

type CollectedSums = { principal: number; interest: number; fee: number; penalty: number; upfront: number };

/** Per-loan sums of posted repayment allocations (and upfront fees); loans where `sortKey` is zero are left out. */
function collected(db: Db, title: string, description: string, columns: DrilldownColumn[], cells: (s: CollectedSums) => Record<string, number>, sortKey: string): Drilldown {
  const rows = db.loans.flatMap((l): DrilldownRow[] => {
    const posted = l.repayments.filter((r) => r.status === "POSTED");
    const sum = (k: "principal" | "interest" | "fee" | "penalty") => posted.reduce((a, r) => a + r.allocation[k], 0);
    const c = cells({ principal: sum("principal"), interest: sum("interest"), fee: sum("fee"), penalty: sum("penalty"), upfront: l.disbursement?.fees ?? 0 });
    return c[sortKey] ? [{ id: l.id, loanId: l.id, cells: { ...loanCells(db, l), ...c } }] : [];
  });
  return build(title, description, [loanCol, borrowerCol, ...columns], rows.sort((a, b) => (b.cells[sortKey] as number) - (a.cells[sortKey] as number)));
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
        "Past-due loans",
        "Loans in servicing with an overdue amount (In arrears or Delinquent), with their overdue amounts.",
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

/** The records behind one dashboard or report figure. Permission checks are the caller's (drilldownPages). */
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

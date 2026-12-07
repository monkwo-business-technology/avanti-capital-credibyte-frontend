"use client";

import Link from "next/link";
import { useMemo } from "react";
import { DatabaseZap } from "lucide-react";
import {
  Alert,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  Grid,
  ModuleHeader,
  Stack,
  StatCard,
  type DataTableColumn,
} from "@credigit/web-ui";

import { positionOf } from "@/lib/domain/commands";
import { useDb, useFormat } from "@/lib/store/hooks";

type ExceptionRow = { id: string; kind: string; sourceRow: string; record: string; recordId: string; href: string; finding: string };

/** Legacy-register migration report: opening positions vs source figures, and every exception for follow-up. */
export function MigrationView() {
  const db = useDb();
  const fmt = useFormat();
  const loans = db.loans.filter((l) => l.migration);
  const investments = db.investments.filter((i) => i.migration);
  const borrower = (id: string) => db.borrowers.find((b) => b.id === id)?.name ?? "";
  const investor = (id: string) => db.investors.find((b) => b.id === id)?.name ?? "";

  const exceptions: ExceptionRow[] = useMemo(
    () => [
      ...loans.flatMap((l) =>
        l.migration!.exceptions.map((e, i) => ({ id: `${l.id}_${i}`, kind: "Loan", sourceRow: l.migration!.sourceRow, record: `${l.ref} · ${borrower(l.borrowerId)}`, recordId: l.id, href: `/loans/${l.id}`, finding: e })),
      ),
      ...investments.flatMap((inv) =>
        (inv.notes ? inv.notes.split(/(?<=\.)\s+/).filter(Boolean) : []).map((e, i) => ({ id: `${inv.id}_${i}`, kind: "Investment", sourceRow: inv.migration!.sourceRow, record: `${inv.ref} · ${investor(inv.investorId)}`, recordId: inv.id, href: `/investments/${inv.id}`, finding: e })),
      ),
    ],
    [db], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const loanRows = [...loans].sort((a, b) => a.migration!.sourceRow.localeCompare(b.migration!.sourceRow, undefined, { numeric: true })).map((l) => {
    const m = l.migration!;
    const cut = positionOf(db, l, m.cutoverDate);
    return { id: l.id, sn: m.sourceRow, name: borrower(l.borrowerId), ref: l.ref, cutover: m.cutoverDate, srcPrincipal: m.sourcePrincipalBalance, sysPrincipal: cut?.principalOutstanding ?? 0, srcBalance: m.sourceLoanBalance, sysBalance: cut?.loanBalance ?? 0, exceptions: m.exceptions.length, status: m.sourceStatus };
  });
  type LoanRow = (typeof loanRows)[number];
  const loanColumns: DataTableColumn<LoanRow>[] = [
    { id: "sn", header: "Row", accessor: "sn", width: 56 },
    { id: "name", header: "Borrower", accessor: "name" },
    { id: "ref", header: "Loan", accessor: "ref", cell: (r) => <span className="whitespace-nowrap">{r.ref}</span> },
    { id: "cutover", header: "Cut-over", accessor: "cutover", cell: (r) => <span className="whitespace-nowrap">{fmt.date(r.cutover)}</span> },
    { id: "srcP", header: "Register principal", accessor: "srcPrincipal", numeric: true, cell: (r) => fmt.money(r.srcPrincipal) },
    { id: "sysP", header: "System principal", accessor: "sysPrincipal", numeric: true, cell: (r) => fmt.money(r.sysPrincipal) },
    { id: "srcB", header: "Register balance", accessor: "srcBalance", numeric: true, cell: (r) => fmt.money(r.srcBalance) },
    { id: "sysB", header: "System balance", accessor: "sysBalance", numeric: true, cell: (r) => fmt.money(r.sysBalance) },
    { id: "match", header: "Reconciled", accessor: (r) => (r.srcPrincipal === r.sysPrincipal && r.srcBalance === r.sysBalance ? "Yes" : "No") },
    { id: "exceptions", header: "Exceptions", accessor: "exceptions", numeric: true },
  ];
  const exceptionColumns: DataTableColumn<ExceptionRow>[] = [
    { id: "kind", header: "Type", accessor: "kind" },
    { id: "row", header: "Register row", accessor: "sourceRow" },
    { id: "record", header: "Record", accessor: "record", cell: (r) => <Link className="text-link hover:underline" href={r.href}>{r.record}</Link> },
    { id: "finding", header: "Finding", accessor: "finding" },
  ];
  const reconciled = loanRows.filter((r) => r.srcPrincipal === r.sysPrincipal && r.srcBalance === r.sysBalance).length;

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<DatabaseZap className="size-6" />}
        eyebrow="Administration"
        title="Data migration"
        description="Loans and investments imported from the legacy registers: opening positions at cut-over, reconciliation against the source figures, and every data-quality finding to confirm with the business."
      />
      <Grid columns={{ base: 1, sm: 2, xl: 4 }} gap="medium">
        <StatCard label="Loans migrated" value={String(loans.length)} hint={`${reconciled} reconciled to the register`} />
        <StatCard label="Investments migrated" value={String(investments.length)} tone="info" />
        <StatCard label="Findings to confirm" value={String(exceptions.length)} tone={exceptions.length ? "warning" : "success"} />
        <StatCard label="Cut-over date" value={loans[0] ? fmt.date(loans[0].migration!.cutoverDate) : "—"} tone="accent" />
      </Grid>
      <Card>
        <CardHeader layout="stack">
          <CardTitle>Loan opening positions</CardTitle>
          <CardDescription>Register figures vs the system ledger at the cut-over date.</CardDescription>
        </CardHeader>
        <CardContent>
          <DataTable label="Migrated loans" columns={loanColumns} data={loanRows} getRowId={(r) => r.id} getRowHref={(r) => `/loans/${r.id}`} linkComponent={Link} paginate={false} exportFilename="migrated-loans.csv" />
        </CardContent>
      </Card>
      <Card>
        <CardHeader layout="stack">
          <CardTitle>Findings</CardTitle>
          <CardDescription>Date formats resolved, arrears not reflected in the register status, missing KYC identifiers and figure differences.</CardDescription>
        </CardHeader>
        <CardContent>
          {exceptions.length === 0 ? (
            <Alert tone="success">No findings.</Alert>
          ) : (
            <Stack gap="medium">
              <DataTable label="Migration findings" columns={exceptionColumns} data={exceptions} getRowId={(r) => r.id} searchable filters={[{ id: "kind", label: "Type", columnId: "kind" }]} exportFilename="migration-findings.csv" />
            </Stack>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

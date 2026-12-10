"use client";

import Link from "next/link";
import { Landmark } from "lucide-react";
import { Badge, Card, CardContent, DataTable, EmptyState, ModuleHeader, StatusBadge, type DataTableColumn, type Tone } from "@credigit/web-ui";

import { agingBucketFor, isServicing, positionOf } from "@/lib/domain/commands";
import type { Loan } from "@/lib/domain/types";
import { useDb, useFormat } from "@/lib/store/hooks";
import { loanStatusLabels, loanStatusTones } from "@/lib/ui/status";

const listed = ["ACTIVE", "IN_ARREARS", "DELINQUENT", "RESTRUCTURED", "CLOSED", "WRITTEN_OFF"];

type Row = Loan & {
  borrowerName: string;
  disbursed: number;
  outstanding: number;
  overdue: number;
  dpd: number;
  bucket: string;
  bucketTone: Tone;
  nextDue?: string;
  statusLabel: string;
};

export function LoanListView() {
  const db = useDb();
  const fmt = useFormat();

  const rows: Row[] = db.loans
    .filter((l) => listed.includes(l.status))
    .map((l) => {
      const pos = isServicing(l) ? positionOf(db, l) : undefined;
      const bucket = pos ? agingBucketFor(db.config, pos.maxDpd) : undefined;
      return {
        ...l,
        borrowerName: db.borrowers.find((b) => b.id === l.borrowerId)?.name ?? "—",
        disbursed: l.disbursement?.gross ?? 0,
        outstanding: pos?.principalOutstanding ?? 0,
        overdue: pos?.overdueAmount ?? 0,
        dpd: pos?.maxDpd ?? 0,
        bucket: bucket?.label ?? "—",
        bucketTone: (bucket?.tone ?? "neutral") as Tone,
        nextDue: pos?.nextDue?.dueDate,
        statusLabel: loanStatusLabels[l.status] ?? l.status,
      };
    });

  const columns: DataTableColumn<Row>[] = [
    { id: "ref", header: "Loan", accessor: "ref", sortable: true, cell: (r) => <span className="whitespace-nowrap font-semibold">{r.ref}</span> },
    { id: "borrower", header: "Borrower", accessor: "borrowerName", sortable: true },
    { id: "product", header: "Product", accessor: "productName", sortable: true },
    { id: "disbursed", header: "Disbursed", accessor: "disbursed", numeric: true, sortable: true, cell: (r) => fmt.money(r.disbursed), csv: (r) => fmt.major(r.disbursed) },
    { id: "outstanding", header: "Outstanding principal", accessor: "outstanding", numeric: true, sortable: true, cell: (r) => fmt.money(r.outstanding), csv: (r) => fmt.major(r.outstanding) },
    { id: "overdue", header: "Overdue", accessor: "overdue", numeric: true, sortable: true, cell: (r) => fmt.money(r.overdue), csv: (r) => fmt.major(r.overdue) },
    { id: "dpd", header: "DPD", accessor: "dpd", numeric: true, sortable: true },
    { id: "bucket", header: "Aging bucket", accessor: "bucket", cell: (r) => (r.bucket === "—" ? "—" : <Badge tone={r.bucketTone}>{r.bucket}</Badge>) },
    { id: "nextDue", header: "Next due", accessor: (r) => r.nextDue ?? "", sortable: true, cell: (r) => fmt.date(r.nextDue) },
    { id: "status", header: "Status", accessor: "statusLabel", sortable: true, cell: (r) => <StatusBadge status={r.status} tones={loanStatusTones} label={r.statusLabel} /> },
  ];

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader icon={<Landmark className="size-6" />} eyebrow="Lending" title="Loans" description="Disbursed loans in servicing and closed loans, with balances and aging as of the business date." />
      <Card>
        <CardContent>
          <DataTable
            label="Loans"
            columns={columns}
            data={rows}
            getRowId={(r) => r.id}
            getRowHref={(r) => `/loans/${r.id}`}
            linkComponent={Link}
            searchable
            searchPlaceholder="Search loan, borrower or product…"
            filters={[
              { id: "status", label: "Status" },
              { id: "product", label: "Product" },
              { id: "bucket", label: "Aging bucket" },
            ]}
            defaultSort={{ id: "dpd", direction: "desc" }}
            exportFilename="loans.csv"
            emptyState={<EmptyState title="No loans found" description="Adjust the search or filters." />}
          />
        </CardContent>
      </Card>
    </div>
  );
}

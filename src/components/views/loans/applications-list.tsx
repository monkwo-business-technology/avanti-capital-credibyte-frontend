"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FilePlus2, FileText } from "lucide-react";
import { Button, DataTable, EmptyState, ModuleHeader, StatusBadge, type DataTableColumn } from "@credigit/web-ui";

import type { Loan } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat } from "@/lib/store/hooks";
import { loanStatusLabels, loanStatusTones, outcomeTones, preDisbursementStatuses } from "@/lib/ui/status";

type Row = Loan & { borrowerName: string };

export function ApplicationsView() {
  const db = useDb();
  const fmt = useFormat();
  const router = useRouter();
  const { can } = useCurrentUser();

  const rows: Row[] = db.loans
    .filter((l) => preDisbursementStatuses.includes(l.status))
    .map((l) => ({ ...l, borrowerName: db.borrowers.find((b) => b.id === l.borrowerId)?.name ?? "—" }));

  const columns: DataTableColumn<Row>[] = [
    { id: "ref", header: "Reference", accessor: "ref", sortable: true, cell: (r) => <span className="font-semibold text-fg">{r.ref}</span> },
    { id: "borrower", header: "Borrower", accessor: "borrowerName", sortable: true },
    { id: "product", header: "Product", accessor: (r) => `${r.productCode} · ${r.productName}`, cell: (r) => <span>{r.productName}<span className="block text-xs text-fg-subtle">{r.productCode}</span></span> },
    { id: "requested", header: "Requested", numeric: true, sortable: true, accessor: (r) => r.requestedAmount, cell: (r) => fmt.money(r.requestedAmount), csv: (r) => fmt.major(r.requestedAmount) },
    { id: "approved", header: "Approved", numeric: true, sortable: true, accessor: (r) => r.approvedAmount ?? 0, cell: (r) => fmt.money(r.approvedAmount), csv: (r) => (r.approvedAmount ? fmt.major(r.approvedAmount) : "") },
    { id: "tenure", header: "Tenure", numeric: true, accessor: "tenure", cell: (r) => `${r.tenure} × ${fmt.lookup("repaymentFrequencies", r.terms.frequency).toLowerCase()}` },
    {
      id: "eligibility",
      header: "Eligibility",
      accessor: (r) => r.automatedEligibility?.overall ?? "",
      cell: (r) => (r.automatedEligibility ? <StatusBadge status={r.automatedEligibility.overall} tones={outcomeTones} /> : <span className="text-fg-subtle">—</span>),
    },
    { id: "status", header: "Status", accessor: "status", cell: (r) => <StatusBadge status={r.status} tones={loanStatusTones} label={loanStatusLabels[r.status]} />, csv: (r) => loanStatusLabels[r.status] },
    { id: "created", header: "Created", accessor: "createdAt", sortable: true, cell: (r) => fmt.date(r.createdAt) },
  ];

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<FileText className="size-6" />}
        eyebrow="Origination"
        title="Applications"
        description="Loan applications from draft through underwriting decision and pre-disbursement."
        actions={
          can("applications.create") ? (
            <Button as={Link} href="/applications/new" iconBefore={<FilePlus2 className="size-4" />}>
              New application
            </Button>
          ) : undefined
        }
      />
      <DataTable
        label="Loan applications"
        columns={columns}
        data={rows}
        getRowId={(r) => r.id}
        searchable
        searchPlaceholder="Search reference, borrower, product…"
        defaultSort={{ id: "created", direction: "desc" }}
        filters={[
          {
            id: "status",
            label: "Status",
            columnId: "status",
            options: preDisbursementStatuses.map((s) => ({ value: s, label: loanStatusLabels[s], count: rows.filter((r) => r.status === s).length })),
          },
          { id: "eligibility", label: "Eligibility", columnId: "eligibility" },
        ]}
        onRowClick={(r) => router.push(`/loans/${r.id}`)}
        exportFilename="applications.csv"
        emptyState={<EmptyState icon={<FileText className="size-6" />} title="No applications" description="Create an application to start the origination workflow." />}
      />
    </div>
  );
}

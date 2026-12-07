"use client";

import Link from "next/link";
import { UserPlus, Users } from "lucide-react";
import { Button, Card, CardContent, DataTable, EmptyState, ModuleHeader, StatusBadge, type DataTableColumn } from "@credigit/web-ui";

import { borrowerExposure } from "@/lib/domain/commands";
import type { Borrower } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat } from "@/lib/store/hooks";
import { kycTones } from "@/lib/ui/status";

type Row = Borrower & { typeLabel: string; activeLoans: number; exposure: number; overdue: number };

export function BorrowerListView() {
  const db = useDb();
  const fmt = useFormat();
  const { can } = useCurrentUser();

  const rows: Row[] = db.borrowers.map((b) => {
    const e = borrowerExposure(db, b.id);
    return { ...b, typeLabel: fmt.lookup("borrowerTypes", b.type), activeLoans: e.activeCount, exposure: e.activePrincipal, overdue: e.overdue };
  });

  const columns: DataTableColumn<Row>[] = [
    { id: "ref", header: "Reference", accessor: "ref", sortable: true, cell: (r) => <span className="font-semibold">{r.ref}</span> },
    { id: "name", header: "Name", accessor: "name", sortable: true },
    { id: "type", header: "Type", accessor: "typeLabel", sortable: true },
    { id: "primaryId", header: "Primary ID", accessor: "primaryId" },
    { id: "kyc", header: "KYC", accessor: "kycStatus", sortable: true, cell: (r) => <StatusBadge status={r.kycStatus} tones={kycTones} /> },
    { id: "tier", header: "Risk tier", accessor: (r) => r.riskTier ?? "—" },
    { id: "loans", header: "Active loans", accessor: "activeLoans", numeric: true, sortable: true },
    { id: "exposure", header: "Exposure", accessor: "exposure", numeric: true, sortable: true, cell: (r) => fmt.money(r.exposure), csv: (r) => fmt.major(r.exposure) },
    { id: "overdue", header: "Overdue", accessor: "overdue", numeric: true, sortable: true, cell: (r) => fmt.money(r.overdue), csv: (r) => fmt.major(r.overdue) },
    { id: "created", header: "Registered", accessor: "createdAt", sortable: true, cell: (r) => fmt.date(r.createdAt) },
  ];

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<Users className="size-6" />}
        eyebrow="Lending"
        title="Borrowers"
        description="Individual and business borrowers, KYC status and exposure."
        actions={
          can("borrowers.create") ? (
            <Button as={Link} href="/borrowers/new" iconBefore={<UserPlus className="size-4" />}>
              Register borrower
            </Button>
          ) : undefined
        }
      />
      <Card>
        <CardContent>
          <DataTable
            label="Borrowers"
            columns={columns}
            data={rows}
            getRowId={(r) => r.id}
            getRowHref={(r) => `/borrowers/${r.id}`}
            linkComponent={Link}
            searchable
            searchPlaceholder="Search name, reference or ID…"
            filters={[
              { id: "type", label: "Type" },
              { id: "kyc", label: "KYC status" },
            ]}
            defaultSort={{ id: "created", direction: "desc" }}
            exportFilename="borrowers.csv"
            emptyState={<EmptyState title="No borrowers found" description="Adjust the search or filters." />}
          />
        </CardContent>
      </Card>
    </div>
  );
}

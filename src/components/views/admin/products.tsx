"use client";

import Link from "next/link";
import { Layers, Plus } from "lucide-react";
import { Button, DataTable, ModuleHeader, StatusBadge, type DataTableColumn } from "@credigit/web-ui";

import type { LoanProduct } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat } from "@/lib/store/hooks";
import { productStatusTones } from "@/lib/ui/status";

export function ProductsView() {
  const db = useDb();
  const fmt = useFormat();
  const { can } = useCurrentUser();

  const columns: DataTableColumn<LoanProduct>[] = [
    { id: "code", header: "Code", accessor: "code", sortable: true, cell: (p) => <span className="font-semibold text-fg">{p.code}</span> },
    { id: "name", header: "Name", accessor: "name", sortable: true },
    { id: "type", header: "Borrower type", accessor: (p) => fmt.lookup("borrowerTypes", p.borrowerType) },
    { id: "principal", header: "Principal range", accessor: (p) => `${fmt.money(p.principalMin)} – ${fmt.money(p.principalMax)}`, sortValue: (p) => p.principalMax },
    { id: "tenure", header: "Tenure", accessor: (p) => `${p.tenureMin}–${p.tenureMax} installments` },
    { id: "rate", header: "Pricing", accessor: (p) => `${fmt.percent(p.annualRate)} p.a. · ${fmt.lookup("interestMethods", p.interestMethod)}`, sortValue: (p) => p.annualRate },
    { id: "frequency", header: "Frequency", accessor: (p) => fmt.lookup("repaymentFrequencies", p.frequency) },
    { id: "status", header: "Status", accessor: "status", cell: (p) => <StatusBadge status={p.status} tones={productStatusTones} /> },
    { id: "version", header: "Version", accessor: "version", numeric: true },
  ];

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<Layers className="size-6" />}
        eyebrow="Administration"
        title="Loan products"
        description="Product bounds, pricing, fees, penalties, allocation waterfall and eligibility rules — all configurable, versioned and audited."
        actions={
          can("products.manage") ? (
            <Button as={Link} href="/admin/products/new" iconBefore={<Plus className="size-4" />}>
              New product
            </Button>
          ) : undefined
        }
      />
      <DataTable
        label="Loan products"
        columns={columns}
        data={db.products}
        getRowId={(p) => p.id}
        getRowHref={(p) => `/admin/products/${p.id}`}
        linkComponent={Link}
        searchable
        filters={[{ id: "status", label: "Status", columnId: "status" }, { id: "type", label: "Borrower type", columnId: "type" }]}
        exportFilename="loan-products.csv"
      />
    </div>
  );
}

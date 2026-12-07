"use client";

import Link from "next/link";
import { useState } from "react";
import { Plus, UserRound } from "lucide-react";
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  DescriptionList,
  EmptyState,
  EntityHeader,
  Grid,
  ModuleHeader,
  StatCard,
  StatusBadge,
  type DataTableColumn,
} from "@credigit/web-ui";

import type { Investment, Investor } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat } from "@/lib/store/hooks";
import { NewInvestorModal } from "./investment-new";
import { investmentStatusLabels, investmentStatusTones, officerName, tenorLabel } from "./investments-list";

type Row = Investor & { live: number; funding: number; monthly: number; officer: string };

export function InvestorsView() {
  const db = useDb();
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const [adding, setAdding] = useState(false);
  const rows: Row[] = db.investors.map((i) => {
    const live = db.investments.filter((x) => x.investorId === i.id && x.status === "ACTIVE");
    return { ...i, live: live.length, funding: live.reduce((a, x) => a + x.amount, 0), monthly: live.reduce((a, x) => a + x.monthlyInterest, 0), officer: officerName(db, i.accountOfficerId) };
  });
  const columns: DataTableColumn<Row>[] = [
    { id: "ref", header: "Reference", accessor: "ref" },
    { id: "name", header: "Name", accessor: "name", cell: (r) => <span className="font-semibold text-fg">{r.name}</span> },
    { id: "type", header: "Type", accessor: (r) => fmt.lookup("investorTypes", r.type) },
    { id: "live", header: "Active investments", accessor: "live", numeric: true },
    { id: "funding", header: "Funding", accessor: "funding", numeric: true, cell: (r) => fmt.money(r.funding), csv: (r) => fmt.major(r.funding) },
    { id: "monthly", header: "Interest / month", accessor: "monthly", numeric: true, cell: (r) => fmt.money(r.monthly), csv: (r) => fmt.major(r.monthly) },
    { id: "officer", header: "Account officer", accessor: "officer" },
  ];
  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<UserRound className="size-6" />}
        eyebrow="Treasury"
        title="Investors"
        description="Individuals and companies funding the loan book."
        actions={
          can("investments.manage") ? (
            <Button iconBefore={<Plus className="size-4" />} onClick={() => setAdding(true)}>
              New investor
            </Button>
          ) : undefined
        }
      />
      <DataTable label="Investors" columns={columns} data={rows} getRowId={(r) => r.id} getRowHref={(r) => `/investors/${r.id}`} linkComponent={Link} searchable filters={[{ id: "type", label: "Type", columnId: "type" }, { id: "officer", label: "Account officer", columnId: "officer" }]} exportFilename="investors.csv" />
      {adding && <NewInvestorModal onClose={() => setAdding(false)} />}
    </div>
  );
}

export function InvestorDetailView({ id }: { id: string }) {
  const db = useDb();
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const investor = db.investors.find((i) => i.id === id);
  if (!investor) return <EmptyState title="Investor not found" action={<Button as={Link} href="/investors">Back to investors</Button>} />;
  const investments = db.investments.filter((x) => x.investorId === id);
  const live = investments.filter((x) => x.status === "ACTIVE");
  const columns: DataTableColumn<Investment>[] = [
    { id: "ref", header: "Reference", accessor: "ref" },
    { id: "amount", header: "Amount", accessor: "amount", numeric: true, cell: (r) => fmt.money(r.amount) },
    { id: "effective", header: "Effective", accessor: "effectiveDate", cell: (r) => fmt.date(r.effectiveDate) },
    { id: "tenor", header: "Tenor", accessor: (r) => tenorLabel(fmt, r) },
    { id: "rate", header: "Rate", accessor: "annualRate", numeric: true, cell: (r) => fmt.percent(r.annualRate) },
    { id: "maturity", header: "Maturity", accessor: "maturityDate", cell: (r) => fmt.date(r.maturityDate) },
    { id: "monthly", header: "Interest / month", accessor: "monthlyInterest", numeric: true, cell: (r) => fmt.money(r.monthlyInterest) },
    { id: "status", header: "Status", accessor: "status", cell: (r) => <StatusBadge status={r.status} tones={investmentStatusTones} label={investmentStatusLabels[r.status]} /> },
  ];
  return (
    <div className="flex flex-col gap-6">
      <EntityHeader
        back={{ href: "/investors", label: "Investors" }}
        linkComponent={Link}
        eyebrow={fmt.lookup("investorTypes", investor.type)}
        title={investor.name}
        identifier={investor.ref}
        actions={
          can("investments.manage") ? (
            <Button as={Link} href={`/investments/new?investor=${investor.id}`} iconBefore={<Plus className="size-4" />}>
              Book investment
            </Button>
          ) : undefined
        }
      />
      <Grid columns={{ base: 1, sm: 3 }} gap="medium">
        <StatCard label="Active funding" value={fmt.money(live.reduce((a, x) => a + x.amount, 0))} hint={`${live.length} active`} />
        <StatCard label="Interest per month" value={fmt.money(live.reduce((a, x) => a + x.monthlyInterest, 0))} tone="warning" />
        <StatCard label="All investments" value={String(investments.length)} tone="info" />
      </Grid>
      <Card>
        <CardHeader>
          <CardTitle>Profile</CardTitle>
        </CardHeader>
        <CardContent>
          <DescriptionList
            columns={3}
            items={[
              { label: "Phone", value: investor.phone },
              { label: "Email", value: investor.email },
              { label: "Address", value: investor.address },
              { label: "Bank account", value: investor.bankAccount, mono: true },
              { label: "Account officer", value: officerName(db, investor.accountOfficerId) },
              { label: "Registered", value: `${investor.createdBy} · ${fmt.dateTime(investor.createdAt)}` },
            ]}
          />
        </CardContent>
      </Card>
      <DataTable label="Investments" columns={columns} data={investments} getRowId={(r) => r.id} getRowHref={(r) => `/investments/${r.id}`} linkComponent={Link} paginate={false} />
    </div>
  );
}

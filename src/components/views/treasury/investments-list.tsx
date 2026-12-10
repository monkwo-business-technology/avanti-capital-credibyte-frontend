"use client";

import Link from "next/link";
import { useMemo } from "react";
import { CalendarClock, HandCoins, Landmark, PiggyBank, Plus } from "lucide-react";
import {
  Button,
  Card,
  CardContent,
  DataTable,
  Grid,
  ModuleHeader,
  StatCard,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  type DataTableColumn,
  type Tone,
} from "@credigit/web-ui";

import { addDays } from "@/lib/domain/dates";
import { ruleNumber } from "@/lib/domain/rules";
import type { Db, Investment } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, type Formatters } from "@/lib/store/hooks";

export const investmentStatusTones: Record<string, Tone> = { PENDING_APPROVAL: "info", ACTIVE: "brand", MATURED: "success", LIQUIDATED: "neutral", ROLLED_OVER: "accent", REJECTED: "danger" };
export const investmentStatusLabels: Record<string, string> = { PENDING_APPROVAL: "Pending approval", ACTIVE: "Active", MATURED: "Matured", LIQUIDATED: "Liquidated", ROLLED_OVER: "Rolled over", REJECTED: "Rejected" };

export function tenorLabel(fmt: Formatters, inv: Pick<Investment, "tenor">) {
  return `${inv.tenor.value} ${fmt.lookup("tenorUnits", inv.tenor.unit).toLowerCase()}`;
}

export function officerName(db: Db, id?: string) {
  const u = db.users.find((x) => x.id === id);
  return u ? (u.alias ?? u.name) : "—";
}

type Row = Investment & { investor: string; officer: string; sn: string };

export function InvestmentsListView() {
  const db = useDb();
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const rows: Row[] = useMemo(
    () =>
      [...db.investments]
        .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate))
        .map((i, idx) => ({ ...i, investor: db.investors.find((x) => x.id === i.investorId)?.name ?? "", officer: officerName(db, i.accountOfficerId), sn: i.migration?.sourceRow ?? String(idx + 1) })),
    [db],
  );
  const live = rows.filter((r) => r.status === "ACTIVE");
  const today = fmt.businessDate;
  const payoutDays = ruleNumber(db.config, "dashboard.investments.payoutWindowDays");
  const maturityDays = ruleNumber(db.config, "dashboard.investments.maturityWindowDays");
  const payoutsUntil = addDays(today, payoutDays);
  const maturingUntil = addDays(today, maturityDays);
  const payoutsDue = live.flatMap((r) => r.payouts.filter((p) => !p.paidAt && p.dueDate <= payoutsUntil)).reduce((a, p) => a + p.interest + p.principal, 0);
  const maturing = live.filter((r) => r.maturityDate <= maturingUntil);
  const sum = (k: "amount" | "monthlyInterest") => live.reduce((a, r) => a + r[k], 0);

  const columns: DataTableColumn<Row>[] = [
    { id: "sn", header: "S/N", accessor: "sn", width: 56 },
    { id: "investor", header: "Name of customer", accessor: "investor", cell: (r) => <span className="font-semibold text-fg">{r.investor}</span> },
    { id: "amount", header: "Funding amount", accessor: "amount", numeric: true, cell: (r) => fmt.money(r.amount), csv: (r) => fmt.major(r.amount) },
    { id: "effective", header: "Effective date", accessor: "effectiveDate", cell: (r) => fmt.date(r.effectiveDate) },
    { id: "tenor", header: "Tenor", accessor: (r) => tenorLabel(fmt, r) },
    { id: "rate", header: "Rate", accessor: "annualRate", numeric: true, cell: (r) => fmt.percent(r.annualRate) },
    { id: "maturity", header: "Maturity date", accessor: "maturityDate", cell: (r) => fmt.date(r.maturityDate) },
    { id: "interest", header: "Funding interest per month", accessor: "monthlyInterest", numeric: true, cell: (r) => fmt.money(r.monthlyInterest), csv: (r) => fmt.major(r.monthlyInterest) },
    { id: "officer", header: "Account officer", accessor: "officer" },
    { id: "status", header: "Status", accessor: "status", cell: (r) => <StatusBadge status={r.status} tones={investmentStatusTones} label={investmentStatusLabels[r.status]} /> },
  ];

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<PiggyBank className="size-6" />}
        eyebrow="Treasury"
        title="Investment portfolio"
        description="Investor funding: amounts, tenors (months or years), rates, maturities and monthly funding interest."
        actions={
          can("investments.manage") ? (
            <Button as={Link} href="/investments/new" iconBefore={<Plus className="size-4" />}>
              Book investment
            </Button>
          ) : undefined
        }
      />
      <Grid columns={{ base: 1, sm: 2, xl: 4 }} gap="medium">
        <StatCard label="Total funding" value={fmt.compact(sum("amount"))} hint={`${live.length} active investments`} icon={<Landmark className="size-5" />} />
        <StatCard label="Monthly interest cost" value={fmt.compact(sum("monthlyInterest"))} icon={<HandCoins className="size-5" />} tone="warning" />
        <StatCard label={`Payouts due in ${payoutDays} days`} value={fmt.compact(payoutsDue)} icon={<CalendarClock className="size-5" />} tone="info" />
        <StatCard label={`Maturing in ${maturityDays} days`} value={String(maturing.length)} hint={fmt.money(maturing.reduce((a, r) => a + r.amount, 0))} icon={<CalendarClock className="size-5" />} tone="accent" />
      </Grid>
      <DataTable
        label="Investment portfolio"
        columns={columns}
        data={rows}
        getRowId={(r) => r.id}
        getRowHref={(r) => `/investments/${r.id}`}
        linkComponent={Link}
        searchable
        filters={[
          { id: "status", label: "Status", columnId: "status" },
          { id: "officer", label: "Account officer", columnId: "officer" },
        ]}
        paginate={false}
        exportFilename={`investment-portfolio-${today}.csv`}
      />
      <Card>
        <CardContent>
          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell>Totals (active)</TableHeaderCell>
                <TableHeaderCell numeric>Funding amount</TableHeaderCell>
                <TableHeaderCell numeric>Funding interest per month</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              <TableRow>
                <TableCell className="font-bold">Total</TableCell>
                <TableCell numeric className="font-bold">{fmt.money(sum("amount"))}</TableCell>
                <TableCell numeric className="font-bold">{fmt.money(sum("monthlyInterest"))}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

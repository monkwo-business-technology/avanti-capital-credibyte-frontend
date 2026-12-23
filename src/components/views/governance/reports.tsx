"use client";

import { useState } from "react";
import { AlertTriangle, Banknote, BarChart3, Landmark, PiggyBank, Printer, Receipt, Scale, XCircle } from "lucide-react";
import {
  AreaChart,
  BarChart,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  EmptyState,
  Field,
  Grid,
  Input,
  ModuleHeader,
  Select,
  StackedBarChart,
  StatCard,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tabs,
  type DataTableColumn,
} from "@credigit/web-ui";

import { reportDrilldownPermission, type DrilldownRequest, type DrilldownWidget } from "@/lib/domain/drilldown";
import { loanStatement, portfolioSummary, type StatementLine } from "@/lib/domain/portfolio";
import type { BureauReport } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat } from "@/lib/store/hooks";
import { bureauTones, loanStatusLabels, loanStatusTones } from "@/lib/ui/status";

import { DashboardDrilldown } from "../dashboard-drilldown";

export function ReportsView() {
  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<BarChart3 className="size-6" />}
        eyebrow="Reporting"
        title="Reports & statements"
        description="Portfolio and delinquency summary, chronological loan statements and the credit bureau inquiry log."
      />
      <Tabs
        label="Reports"
        items={[
          { id: "portfolio", label: "Portfolio summary", content: <PortfolioReport /> },
          { id: "statement", label: "Loan statement", content: <StatementReport /> },
          { id: "bureau", label: "Bureau inquiries", content: <BureauLog /> },
        ]}
      />
    </div>
  );
}

function PortfolioReport() {
  const db = useDb();
  const fmt = useFormat();
  const s = portfolioSummary(db);
  const par = s.outstandingPrincipal ? (s.parPrincipal / s.outstandingPrincipal) * 100 : 0;
  const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString(db.config.settings.locale, { month: "short", year: "2-digit", timeZone: "UTC" });
  // Drill-down: clicking a figure lists the records behind it, for roles holding that widget's report permission.
  const { can } = useCurrentUser();
  const [drill, setDrill] = useState<DrilldownRequest | null>(null);
  const drillable = (widget: DrilldownWidget) => !!reportDrilldownPermission[widget] && can(reportDrilldownPermission[widget]!);
  const open = (widget: DrilldownWidget, key: string, series?: string) => (drillable(widget) ? () => setDrill({ widget, key, series }) : undefined);
  const statusEntries = Object.entries(s.countsByStatus);

  return (
    <div className="flex flex-col gap-6">
      <p className="text-sm text-fg-muted">As of business date {fmt.date(fmt.businessDate)} · amounts in {fmt.currencyCode}</p>
      <Grid columns={{ base: 1, sm: 2, xl: 4 }} gap="medium">
        <StatCard onClick={open("kpis", "totalDisbursed")} label="Total disbursed" value={fmt.money(s.totalDisbursed)} hint={`${s.disbursedCount} loans`} icon={<Banknote className="size-5" />} />
        <StatCard onClick={open("kpis", "outstandingPrincipal")} label="Outstanding principal" value={fmt.money(s.outstandingPrincipal)} hint="Active, delinquent & restructured" icon={<Landmark className="size-5" />} tone="accent" />
        <StatCard onClick={open("kpis", "overdue")} label="Total overdue" value={fmt.money(s.overdue)} hint={`PAR ${fmt.percent(Number(par.toFixed(2)))} · ${fmt.money(s.parPrincipal)} at risk`} icon={<AlertTriangle className="size-5" />} tone="danger" />
        <StatCard onClick={open("kpis", "interestCollected")} label="Interest collected" value={fmt.money(s.interestCollected)} hint={`${fmt.money(s.principalCollected)} principal collected`} icon={<PiggyBank className="size-5" />} tone="success" />
        <StatCard onClick={open("kpis", "feesCollected")} label="Fees collected" value={fmt.money(s.feesCollected + s.upfrontFees)} hint={`${fmt.money(s.upfrontFees)} upfront at disbursement`} icon={<Receipt className="size-5" />} tone="info" />
        <StatCard onClick={open("kpis", "penaltiesCollected")} label="Penalties collected" value={fmt.money(s.penaltiesCollected)} icon={<Scale className="size-5" />} tone="warning" />
        <StatCard onClick={open("kpis", "writtenOff")} label="Written off" value={fmt.money(s.writtenOff)} hint={`${s.countsByStatus.WRITTEN_OFF ?? 0} loan(s)`} icon={<XCircle className="size-5" />} tone="neutral" />
        <StatCard onClick={open("kpis", "portfolioAtRisk")} label="Portfolio at risk" value={fmt.percent(Number(par.toFixed(2)))} hint="Principal of loans with DPD > 0" icon={<AlertTriangle className="size-5" />} tone={par > 10 ? "danger" : "warning"} />
      </Grid>

      <Grid columns={{ base: 1, lg: 2 }} gap="medium">
        <Card>
          <CardHeader>
            <CardTitle>Loan counts by status</CardTitle>
          </CardHeader>
          <CardContent>
            <BarChart
              orientation="horizontal"
              data={statusEntries.map(([status, value]) => ({ label: loanStatusLabels[status] ?? status, value }))}
              valueFormatter={(v) => String(v)}
              onBarClick={drillable("status") ? (_, i) => setDrill({ widget: "status", key: statusEntries[i][0] }) : undefined}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Principal and overdue by aging bucket</CardTitle>
          </CardHeader>
          <CardContent>
            <StackedBarChart
              mode="grouped"
              categories={s.buckets.map((b) => b.label)}
              series={[
                { name: "Outstanding principal", values: s.buckets.map((b) => fmt.major(b.principal)), tone: "brand" },
                { name: "Overdue", values: s.buckets.map((b) => fmt.major(b.overdue)), tone: "danger" },
              ]}
              valueFormatter={(v) => fmt.compact(fmt.toMinor(v))}
              label="Principal and overdue by aging bucket"
              onBarClick={drillable("aging") ? (bar) => setDrill({ widget: "aging", key: s.buckets[bar.categoryIndex].code }) : undefined}
            />
          </CardContent>
        </Card>
      </Grid>

      <Card>
        <CardHeader layout="stack">
          <CardTitle>Portfolio at risk by aging bucket</CardTitle>
          <CardDescription>Buckets are configured in Administration → Configuration.</CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell>Bucket</TableHeaderCell>
                <TableHeaderCell numeric>DPD range</TableHeaderCell>
                <TableHeaderCell numeric>Loans</TableHeaderCell>
                <TableHeaderCell numeric>Outstanding principal</TableHeaderCell>
                <TableHeaderCell numeric>Overdue</TableHeaderCell>
                <TableHeaderCell numeric>Share of principal</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {s.buckets.map((b) => {
                const cfg = db.config.agingBuckets.find((x) => x.code === b.code);
                return (
                  <TableRow key={b.code}>
                    <TableCell>
                      <StatusBadge status={b.code} label={b.label} tones={{ [b.code]: cfg?.tone ?? "neutral" }} />
                    </TableCell>
                    <TableCell numeric>{cfg ? `${cfg.minDpd}${cfg.maxDpd === null ? "+" : `–${cfg.maxDpd}`}` : "—"}</TableCell>
                    <TableCell numeric>
                      {drillable("aging") && b.count ? (
                        <Button variant="text" size="small" onClick={() => setDrill({ widget: "aging", key: b.code })}>
                          {b.count}
                        </Button>
                      ) : (
                        b.count
                      )}
                    </TableCell>
                    <TableCell numeric>{fmt.money(b.principal)}</TableCell>
                    <TableCell numeric>{fmt.money(b.overdue)}</TableCell>
                    <TableCell numeric>{s.outstandingPrincipal ? fmt.percent(Number(((b.principal / s.outstandingPrincipal) * 100).toFixed(1))) : "—"}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Monthly disbursements and collections</CardTitle>
        </CardHeader>
        <CardContent>
          <AreaChart
            series={[
              { name: "Disbursed", points: s.monthly.map((m) => ({ x: monthLabel(m.month), y: fmt.major(m.disbursed) })), tone: "brand" },
              { name: "Collected", points: s.monthly.map((m) => ({ x: monthLabel(m.month), y: fmt.major(m.collected) })), tone: "accent" },
            ]}
            yFormatter={(v) => fmt.compact(fmt.toMinor(v))}
            showLegend
            label="Monthly disbursements and collections"
            onPointClick={drillable("monthly") ? (_, si, pi) => setDrill({ widget: "monthly", key: s.monthly[pi].month, series: si === 0 ? "disbursed" : "collected" }) : undefined}
          />
        </CardContent>
      </Card>
      <DashboardDrilldown page="portfolio" request={drill} onClose={() => setDrill(null)} />
    </div>
  );
}

function StatementReport() {
  const db = useDb();
  const fmt = useFormat();
  const loans = db.loans.filter((l) => l.disbursement);
  const [loanId, setLoanId] = useState(loans[0]?.id ?? "");
  const loan = loans.find((l) => l.id === loanId);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const lines = loan ? loanStatement(db, loan, from || undefined, to || undefined) : [];
  const borrower = db.borrowers.find((b) => b.id === loan?.borrowerId);

  const columns: DataTableColumn<StatementLine & { idx: number }>[] = [
    { id: "date", header: "Date", accessor: "date", cell: (l) => fmt.date(l.date), csv: (l) => l.date },
    { id: "description", header: "Description", accessor: "description", cell: (l) => (l.reversed ? <span className="text-fg-muted line-through">{l.description}</span> : l.description) },
    { id: "scheduled", header: "Scheduled due", numeric: true, accessor: (l) => l.scheduled ?? 0, cell: (l) => (l.scheduled ? fmt.money(l.scheduled) : ""), csv: (l) => (l.scheduled ? fmt.major(l.scheduled) : "") },
    { id: "debit", header: "Debit", accessor: "debit", numeric: true, cell: (l) => (l.debit ? fmt.money(l.debit) : ""), csv: (l) => fmt.major(l.debit) },
    { id: "credit", header: "Credit", accessor: "credit", numeric: true, cell: (l) => (l.credit ? fmt.money(l.credit) : ""), csv: (l) => fmt.major(l.credit) },
    { id: "balance", header: "Running balance", accessor: "balance", numeric: true, cell: (l) => fmt.money(l.balance), csv: (l) => fmt.major(l.balance) },
  ];

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardContent>
          <Grid columns={{ base: 1, md: 3 }} gap="medium">
            <Field label="Loan" htmlFor="stmt-loan">
              <Select
                id="stmt-loan"
                value={loanId}
                onChange={(e) => setLoanId(e.target.value)}
                options={loans.map((l) => ({ value: l.id, label: `${l.ref} — ${db.borrowers.find((b) => b.id === l.borrowerId)?.name ?? ""}` }))}
              />
            </Field>
            <Field label="From" htmlFor="stmt-from" optional>
              <Input id="stmt-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="To" htmlFor="stmt-to" optional>
              <Input id="stmt-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
          </Grid>
        </CardContent>
      </Card>
      {!loan ? (
        <EmptyState title="No disbursed loans" description="Statements are available once a loan has been disbursed." />
      ) : (
        <Card>
          <CardHeader layout="stack" actions={<Button variant="tertiary" size="small" iconBefore={<Printer className="size-4" />} onClick={() => window.print()}>Print</Button>}>
            <CardTitle>
              Statement — {loan.ref} · {borrower?.name}
            </CardTitle>
            <CardDescription>
              {loan.productName} · <StatusBadge status={loan.status} tones={loanStatusTones} label={loanStatusLabels[loan.status]} /> · Disbursed {fmt.date(loan.disbursement?.date)} · {from || to ? `Period ${from ? fmt.date(from) : "start"} – ${to ? fmt.date(to) : "today"}` : "Full history"}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <DataTable
              label={`Statement for ${loan.ref}`}
              columns={columns}
              data={lines.map((l, idx) => ({ ...l, idx }))}
              getRowId={(l) => String(l.idx)}
              paginate={false}
              searchable={false}
              exportFilename={`statement-${loan.ref}.csv`}
              emptyState={<EmptyState title="No entries in this period" />}
            />
          </CardContent>
        </Card>
      )}
    </div>
  );
}

function BureauLog() {
  const db = useDb();
  const fmt = useFormat();
  const columns: DataTableColumn<BureauReport>[] = [
    { id: "at", header: "Inquired", accessor: "inquiredAt", sortable: true, cell: (r) => fmt.dateTime(r.inquiredAt) },
    { id: "borrower", header: "Borrower", accessor: (r) => db.borrowers.find((b) => b.id === r.borrowerId)?.name ?? r.borrowerId, sortable: true },
    { id: "loan", header: "Loan", accessor: (r) => db.loans.find((l) => l.id === r.loanId)?.ref ?? "—" },
    { id: "bureau", header: "Bureau", accessor: "bureauName" },
    { id: "trigger", header: "Trigger", accessor: "trigger" },
    { id: "by", header: "Initiated by", accessor: "initiatedBy" },
    { id: "ref", header: "Bureau ref", accessor: (r) => r.bureauRef ?? "—" },
    { id: "score", header: "Score", accessor: (r) => r.score ?? "", numeric: true, sortable: true },
    { id: "defaults", header: "Defaults", accessor: (r) => r.defaults ?? "", numeric: true },
    { id: "status", header: "Status", accessor: "status", cell: (r) => <StatusBadge status={r.status} tones={bureauTones} /> },
  ];
  return (
    <DataTable
      label="Credit bureau inquiry log"
      columns={columns}
      data={db.bureauReports}
      getRowId={(r) => r.id}
      searchable
      defaultSort={{ id: "at", direction: "desc" }}
      filters={[{ id: "trigger", label: "Trigger", columnId: "trigger" }, { id: "status", label: "Status", columnId: "status" }]}
      exportFilename="bureau-inquiries.csv"
    />
  );
}

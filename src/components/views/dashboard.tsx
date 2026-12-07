"use client";

import Link from "next/link";
import { AlertTriangle, Banknote, ClipboardCheck, FileText, Landmark, PiggyBank, TrendingUp, Wallet } from "lucide-react";
import {
  ActivityFeed,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DonutChart,
  Grid,
  MiniBarList,
  ModuleHeader,
  StackedBarChart,
  StatCard,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@credigit/web-ui";

import { positionOf } from "@/lib/domain/commands";
import { portfolioSummary } from "@/lib/domain/portfolio";
import { useCurrentUser, useDb, useFormat } from "@/lib/store/hooks";
import { loanStatusLabels, loanStatusTones } from "@/lib/ui/status";

export function DashboardView() {
  const db = useDb();
  const fmt = useFormat();
  const { user, role, can } = useCurrentUser();
  const s = portfolioSummary(db);
  const parPct = s.outstandingPrincipal ? (s.parPrincipal / s.outstandingPrincipal) * 100 : 0;
  const pipeline = db.loans.filter((l) => ["SUBMITTED", "UNDER_REVIEW"].includes(l.status));
  const pendingApprovals = db.requests.filter((r) => r.status === "PENDING");

  const statusSegments = Object.entries(s.countsByStatus).map(([status, value]) => ({ label: loanStatusLabels[status] ?? status, value, tone: loanStatusTones[status] }));
  const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString(db.config.settings.locale, { month: "short", timeZone: "UTC" });
  const topDelinquent = db.loans
    .filter((l) => l.status === "DELINQUENT")
    .map((l) => ({ loan: l, pos: positionOf(db, l)! }))
    .sort((a, b) => b.pos.overdueAmount - a.pos.overdueAmount);

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        eyebrow={`Business date ${fmt.date(fmt.businessDate)}`}
        title={`Welcome back, ${user?.name.split(" ")[0]}`}
        description={`${role?.name} · ${db.config.settings.institutionName} loan portfolio at a glance.`}
        actions={
          <>
            {can("applications.create") && (
              <Button as={Link} href="/applications/new" iconBefore={<FileText className="size-4" />}>
                New application
              </Button>
            )}
            {can("reports.view") && (
              <Button as={Link} href="/reports" variant="tertiary">
                Portfolio report
              </Button>
            )}
          </>
        }
      />

      <Grid columns={{ base: 1, sm: 2, xl: 4 }} gap="medium">
        <StatCard label="Total disbursed" value={fmt.compact(s.totalDisbursed)} hint={`${s.disbursedCount} loans`} icon={<Banknote className="size-5" />} />
        <StatCard label="Outstanding principal" value={fmt.compact(s.outstandingPrincipal)} hint={`${(s.countsByStatus.ACTIVE ?? 0) + (s.countsByStatus.DELINQUENT ?? 0) + (s.countsByStatus.RESTRUCTURED ?? 0)} loans in servicing`} icon={<Landmark className="size-5" />} tone="accent" />
        <StatCard label="Portfolio at risk" value={fmt.percent(Number(parPct.toFixed(1)))} hint={`${fmt.compact(s.overdue)} overdue`} icon={<AlertTriangle className="size-5" />} tone={parPct > 10 ? "danger" : "warning"} />
        <StatCard label="Interest & fees collected" value={fmt.compact(s.interestCollected + s.feesCollected + s.upfrontFees)} hint={`${fmt.compact(s.penaltiesCollected)} penalties`} icon={<PiggyBank className="size-5" />} tone="success" />
      </Grid>

      <Grid columns={{ base: 1, lg: 2 }} gap="medium">
        <Card>
          <CardHeader>
            <CardTitle>Disbursements vs collections</CardTitle>
          </CardHeader>
          <CardContent>
            <StackedBarChart
              mode="grouped"
              categories={s.monthly.map((m) => monthLabel(m.month))}
              series={[
                { name: "Disbursed", values: s.monthly.map((m) => fmt.major(m.disbursed)), tone: "brand" },
                { name: "Collected", values: s.monthly.map((m) => fmt.major(m.collected)), tone: "accent" },
              ]}
              valueFormatter={(v) => fmt.compact(fmt.toMinor(v))}
              height={240}
              label="Monthly disbursements and collections"
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Loans by status</CardTitle>
          </CardHeader>
          <CardContent>
            <DonutChart segments={statusSegments} centerLabel="Loans" centerValue={String(db.loans.length)} showLegend label="Loans by status" />
          </CardContent>
        </Card>
      </Grid>

      <Grid columns={{ base: 1, lg: 2 }} gap="medium">
        <Card>
          <CardHeader actions={<Button as={Link} href="/collections" variant="text" size="small">Collections</Button>}>
            <CardTitle>Aging buckets (PAR)</CardTitle>
          </CardHeader>
          <CardContent>
            <MiniBarList
              label="Outstanding principal by aging bucket"
              sort={false}
              showRank={false}
              items={s.buckets.map((b) => ({ label: b.label, value: fmt.major(b.principal), meta: `${b.count} loan(s) · ${fmt.money(b.overdue)} overdue`, tone: b.tone as never }))}
              valueFormatter={(v) => fmt.compact(fmt.toMinor(v))}
            />
          </CardContent>
        </Card>
        <Card>
          <CardHeader actions={<Button as={Link} href="/applications" variant="text" size="small">Pipeline</Button>}>
            <CardTitle>Work queues</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHead>
                <TableRow>
                  <TableHeaderCell>Queue</TableHeaderCell>
                  <TableHeaderCell numeric>Items</TableHeaderCell>
                  <TableHeaderCell numeric>Value</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                <QueueRow href="/applications" icon={<FileText className="size-4" />} label="Applications in underwriting" items={pipeline.length} value={fmt.money(pipeline.reduce((a, l) => a + l.requestedAmount, 0))} />
                <QueueRow href="/disbursements" icon={<Wallet className="size-4" />} label="Approved, awaiting disbursement" items={s.countsByStatus.APPROVED ?? 0} value={fmt.money(db.loans.filter((l) => l.status === "APPROVED").reduce((a, l) => a + (l.approvedAmount ?? 0), 0))} />
                <QueueRow href="/collections" icon={<TrendingUp className="size-4" />} label="Delinquent loans" items={s.countsByStatus.DELINQUENT ?? 0} value={fmt.money(s.overdue)} />
                <QueueRow href="/approvals" icon={<ClipboardCheck className="size-4" />} label="Maker-checker approvals" items={pendingApprovals.length} value="—" />
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      </Grid>

      <Grid columns={{ base: 1, lg: 2 }} gap="medium">
        <Card>
          <CardHeader>
            <CardTitle>Largest arrears</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHead>
                <TableRow>
                  <TableHeaderCell>Loan</TableHeaderCell>
                  <TableHeaderCell>Status</TableHeaderCell>
                  <TableHeaderCell numeric>DPD</TableHeaderCell>
                  <TableHeaderCell numeric>Overdue</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {topDelinquent.map(({ loan, pos }) => (
                  <TableRow key={loan.id}>
                    <TableCell>
                      <Link className="font-semibold text-link hover:underline" href={`/loans/${loan.id}`}>
                        {loan.ref}
                      </Link>
                      <div className="text-sm text-fg-muted">{db.borrowers.find((b) => b.id === loan.borrowerId)?.name}</div>
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={loan.status} tones={loanStatusTones} label={loanStatusLabels[loan.status]} />
                    </TableCell>
                    <TableCell numeric>{pos.maxDpd}</TableCell>
                    <TableCell numeric>{fmt.money(pos.overdueAmount)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        <Card>
          <CardHeader actions={can("audit.view") ? <Button as={Link} href="/audit" variant="text" size="small">Audit trail</Button> : undefined}>
            <CardTitle>Recent activity</CardTitle>
          </CardHeader>
          <CardContent>
            <ActivityFeed
              label="Recent activity"
              items={[...db.audit].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8).map((a) => ({
                id: a.id,
                actor: { name: a.actorName, role: a.actorRole },
                action: a.summary,
                target: a.entityLabel,
                timestamp: a.at,
                tone: a.outcome === "BLOCKED" ? "danger" : undefined,
              }))}
              formatTimestamp={(t) => fmt.dateTime(String(t))}
            />
          </CardContent>
        </Card>
      </Grid>
    </div>
  );
}

function QueueRow({ href, icon, label, items, value }: { href: string; icon: React.ReactNode; label: string; items: number; value: string }) {
  return (
    <TableRow>
      <TableCell>
        <Link href={href} className="inline-flex items-center gap-2 font-semibold text-fg hover:text-link">
          {icon}
          {label}
        </Link>
      </TableCell>
      <TableCell numeric>{items}</TableCell>
      <TableCell numeric>{value}</TableCell>
    </TableRow>
  );
}

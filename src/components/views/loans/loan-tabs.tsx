"use client";

import { useState } from "react";
import { CheckCircle2, FileSearch, Plus, Printer, RotateCcw, XCircle } from "lucide-react";
import {
  ActivityFeed,
  Alert,
  AuditTrail,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Chip,
  ChipList,
  DataTable,
  DescriptionList,
  EmptyState,
  Field,
  Gauge,
  Grid,
  Input,
  KeyValueGrid,
  SegmentedControl,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  type DataTableColumn,
} from "@credigit/web-ui";

import { activeSchedule } from "@/lib/domain/commands";
import { computePositionForSchedule } from "./loan-helpers";
import { loanStatement, type StatementLine } from "@/lib/domain/portfolio";
import type { EligibilityEvaluation, Loan, Repayment } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, useRun } from "@/lib/store/hooks";
import { bureauTones, outcomeTones, ptpTones, repaymentTones } from "@/lib/ui/status";
import { CollateralDialog, ReverseDialog } from "./loan-dialogs";
import { InstallmentStateTable, ScheduleTable } from "./schedule-table";

// -- Overview ------------------------------------------------------------------------

export function OverviewTab({ loan }: { loan: Loan }) {
  const db = useDb();
  const fmt = useFormat();
  const borrower = db.borrowers.find((b) => b.id === loan.borrowerId);
  const schedule = activeSchedule(loan);
  const pos = schedule && loan.disbursement ? computePositionForSchedule(db, loan, schedule) : undefined;
  const t = loan.terms;
  return (
    <div className="flex flex-col gap-6">
      {pos && (
        <KeyValueGrid
          columns={4}
          items={[
            { label: "Principal outstanding", value: fmt.money(pos.principalOutstanding), mono: true },
            { label: "Interest outstanding", value: fmt.money(pos.interestOutstanding), mono: true },
            { label: "Fees outstanding", value: fmt.money(pos.feeOutstanding), mono: true },
            { label: "Penalties outstanding", value: fmt.money(pos.penaltyOutstanding), mono: true },
            { label: "Overdue", value: fmt.money(pos.overdueAmount), mono: true },
            { label: "Days past due", value: String(pos.maxDpd), mono: true },
            { label: "Total paid", value: fmt.money(pos.totalPaid), mono: true },
            { label: "Advance credit", value: fmt.money(pos.advanceCredit), mono: true },
          ]}
        />
      )}
      <Grid columns={{ base: 1, lg: 2 }} gap="medium">
        <Card>
          <CardHeader>
            <CardTitle>Contracted terms</CardTitle>
          </CardHeader>
          <CardContent>
            <DescriptionList
              columns={2}
              items={[
                { label: "Product", value: `${loan.productCode} — ${loan.productName}` },
                { label: "Purpose", value: fmt.lookup("loanPurposes", loan.purpose) },
                { label: "Requested", value: fmt.money(loan.requestedAmount), mono: true },
                { label: "Approved", value: fmt.money(loan.approvedAmount), mono: true },
                { label: "Interest", value: `${fmt.percent(t.annualRate)} p.a. · ${fmt.lookup("interestMethods", t.interestMethod)}` },
                { label: "Repayment", value: `${loan.tenure} × ${fmt.lookup("repaymentFrequencies", t.frequency).toLowerCase()}` },
                { label: "Grace period", value: `${t.gracePeriodDays} day(s)` },
                { label: "Late penalty", value: t.penalty.type === "FLAT" ? `${fmt.money(t.penalty.value)} per overdue installment` : `${fmt.percent(t.penalty.value)} of overdue amount` },
                {
                  label: "Fees",
                  span: 2,
                  value: t.fees.length ? (
                    <ChipList>
                      {t.fees.map((f) => (
                        <Chip key={f.code} size="small">
                          {f.label}: {f.type === "FLAT" ? fmt.money(f.value) : fmt.percent(f.value)} · {f.timing === "UPFRONT" ? "upfront" : "amortised"}
                        </Chip>
                      ))}
                    </ChipList>
                  ) : (
                    "None"
                  ),
                },
                {
                  label: "Allocation waterfall",
                  span: 2,
                  value: (
                    <ChipList>
                      {t.waterfall.map((w, i) => (
                        <Chip key={w} size="small" tone="brand">
                          {i + 1}. {w.charAt(0) + w.slice(1).toLowerCase()}
                        </Chip>
                      ))}
                    </ChipList>
                  ),
                },
              ]}
            />
          </CardContent>
        </Card>
        <div className="flex flex-col gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Borrower</CardTitle>
            </CardHeader>
            <CardContent>
              <DescriptionList
                columns={2}
                items={[
                  { label: "Name", value: borrower?.name },
                  { label: "Reference", value: borrower?.ref, mono: true },
                  { label: "Primary ID", value: borrower?.primaryId, mono: true },
                  { label: "KYC", value: borrower?.kycStatus },
                  { label: "Monthly income", value: fmt.money(borrower?.monthlyIncome), mono: true },
                  { label: "Risk tier", value: fmt.lookup("riskTiers", borrower?.riskTier) },
                ]}
              />
            </CardContent>
          </Card>
          {(loan.decision || loan.disbursement || loan.cancellation || loan.writeOff) && (
            <Card>
              <CardHeader>
                <CardTitle>Lifecycle</CardTitle>
              </CardHeader>
              <CardContent>
                <DescriptionList
                  columns={2}
                  items={[
                    ...(loan.decision
                      ? [
                          { label: "Decision", value: `${loan.decision.outcome} by ${loan.decision.by}`, hint: fmt.dateTime(loan.decision.at) },
                          { label: "Reason / notes", value: [loan.decision.reason, loan.decision.notes].filter(Boolean).join(" — ") || "—" },
                          ...(loan.decision.conditions ? [{ label: "Conditions", value: loan.decision.conditions, span: 2 as const }] : []),
                        ]
                      : []),
                    ...(loan.disbursement
                      ? [
                          { label: "Disbursed", value: `${fmt.date(loan.disbursement.date)} by ${loan.disbursement.by}` },
                          { label: "Channel", value: `${fmt.lookup("disbursementChannels", loan.disbursement.channel)} · ${loan.disbursement.accountRef}` },
                          { label: "Gross / fees", value: `${fmt.money(loan.disbursement.gross)} / ${fmt.money(loan.disbursement.fees)}`, mono: true },
                          { label: "Net released", value: fmt.money(loan.disbursement.net), mono: true, hint: `Ref ${loan.disbursement.reference}` },
                        ]
                      : []),
                    ...(loan.cancellation ? [{ label: "Cancelled", value: `${loan.cancellation.by} — ${loan.cancellation.reason}`, span: 2 as const }] : []),
                    ...(loan.writeOff
                      ? [
                          { label: "Written off", value: `${fmt.dateTime(loan.writeOff.at)} by ${loan.writeOff.by}` },
                          { label: "Amount", value: fmt.money(loan.writeOff.principal + loan.writeOff.interest + loan.writeOff.penalty), mono: true, hint: loan.writeOff.reason },
                        ]
                      : []),
                  ]}
                />
              </CardContent>
            </Card>
          )}
        </div>
      </Grid>
    </div>
  );
}

// -- Eligibility & bureau ---------------------------------------------------------------

function EvaluationCard({ title, ev }: { title: string; ev?: EligibilityEvaluation }) {
  const fmt = useFormat();
  return (
    <Card>
      <CardHeader actions={ev ? <StatusBadge status={ev.overall} tones={outcomeTones} /> : undefined}>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        {ev ? (
          <>
            <p className="mb-3 text-sm text-fg-muted">
              Run {fmt.dateTime(ev.ranAt)} by {ev.ranBy}
            </p>
            <Table>
              <TableHead>
                <TableRow>
                  <TableHeaderCell>Rule</TableHeaderCell>
                  <TableHeaderCell>Result</TableHeaderCell>
                  <TableHeaderCell>Detail</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {ev.results.map((r) => (
                  <TableRow key={r.rule}>
                    <TableCell>
                      <span className="font-semibold text-fg">{r.label}</span>
                    </TableCell>
                    <TableCell>
                      <StatusBadge status={r.outcome} tones={outcomeTones} />
                    </TableCell>
                    <TableCell>{r.detail}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </>
        ) : (
          <EmptyState icon={<FileSearch className="size-6" />} title="Not evaluated yet" />
        )}
      </CardContent>
    </Card>
  );
}

export function EligibilityTab({ loan }: { loan: Loan }) {
  const db = useDb();
  const fmt = useFormat();
  const report = db.bureauReports.find((r) => r.id === (loan.manualEligibility?.bureauReportId ?? loan.bureauReportId)) ?? db.bureauReports.find((r) => r.borrowerId === loan.borrowerId);
  const profile = db.config.bureauProfiles.find((p) => p.id === report?.profileId) ?? db.config.bureauProfiles.find((p) => p.active);
  const bands = profile?.scoreBands ?? [];
  const band = report?.score !== undefined ? bands.find((b) => report.score! >= b.min && report.score! <= b.max) : undefined;
  const failures = (loan.manualEligibility ?? loan.automatedEligibility)?.results.filter((r) => r.outcome === "FAILED") ?? [];
  return (
    <div className="flex flex-col gap-6">
      {failures.length > 0 && (
        <Alert tone="danger" title="Eligibility failures for underwriting review">
          {failures.map((f) => f.detail).join(" · ")}
        </Alert>
      )}
      {loan.signOff && (
        <Alert tone={loan.signOff.override ? "warning" : "success"} title={loan.signOff.override ? `Manual override → ${loan.signOff.outcome}` : `Signed off ${loan.signOff.outcome}`}>
          {loan.signOff.by}, {fmt.dateTime(loan.signOff.at)}: {loan.signOff.notes}
        </Alert>
      )}
      <Grid columns={{ base: 1, xl: 3 }} gap="medium">
        <div className="flex flex-col gap-6 xl:col-span-2">
          <EvaluationCard title="Automated eligibility" ev={loan.automatedEligibility} />
          <EvaluationCard title="Manual eligibility" ev={loan.manualEligibility} />
        </div>
        <Card>
          <CardHeader actions={report ? <StatusBadge status={report.status} tones={bureauTones} /> : undefined}>
            <CardTitle>Credit bureau report</CardTitle>
          </CardHeader>
          <CardContent>
            {report ? (
              <div className="flex flex-col gap-4">
                {report.status === "SUCCESS" && report.score !== undefined ? (
                  <Gauge
                    value={report.score}
                    min={bands[0]?.min ?? 300}
                    max={bands[bands.length - 1]?.max ?? 850}
                    bands={bands.map((b) => ({ to: b.max, tone: b.tone }))}
                    label={`Credit score${band ? ` · ${band.label}` : ""}`}
                  />
                ) : (
                  <Alert tone="warning" title="Unavailable / Pending Retry">
                    The bureau did not respond. The check is flagged for manual verification.
                  </Alert>
                )}
                <DescriptionList
                  columns={1}
                  layout="inline"
                  items={[
                    { label: "Bureau", value: report.bureauName },
                    { label: "Bureau reference", value: report.bureauRef, mono: true },
                    { label: "Risk band", value: report.riskBand },
                    { label: "Response time", value: report.latencyMs !== undefined ? `${report.latencyMs} ms` : undefined },
                    { label: "Defaults", value: report.defaults !== undefined ? String(report.defaults) : undefined },
                    { label: "Delinquencies", value: report.delinquencies !== undefined ? String(report.delinquencies) : undefined },
                    { label: "External accounts", value: report.accounts !== undefined ? String(report.accounts) : undefined },
                    { label: "External debt", value: report.externalDebt !== undefined ? fmt.money(report.externalDebt) : undefined, mono: true },
                    { label: "External monthly obligation", value: report.externalMonthlyObligation !== undefined ? fmt.money(report.externalMonthlyObligation) : undefined, mono: true },
                    { label: "Trigger", value: `${report.trigger === "MANUAL" ? "Manual" : "Automated"} · ${report.initiatedBy}` },
                    { label: "Inquired", value: fmt.dateTime(report.inquiredAt) },
                    { label: "Valid for", value: profile ? `${profile.validityDays} days` : undefined },
                  ]}
                />
              </div>
            ) : (
              <EmptyState icon={<FileSearch className="size-6" />} title="No bureau report" description="Run a credit bureau check from the actions above." />
            )}
          </CardContent>
        </Card>
      </Grid>
    </div>
  );
}

// -- Collateral & documents ---------------------------------------------------------------

export function CollateralTab({ loan }: { loan: Loan }) {
  const db = useDb();
  const fmt = useFormat();
  const run = useRun();
  const { can } = useCurrentUser();
  const [adding, setAdding] = useState(false);
  const product = db.products.find((p) => p.id === loan.productId);
  const threshold = product?.eligibility.collateralRequiredAbove;
  const amount = loan.approvedAmount ?? loan.requestedAmount;
  const editable = can("applications.collateral.manage") && !["CLOSED", "WRITTEN_OFF", "CANCELLED", "REJECTED"].includes(loan.status);
  const verifTones = { PENDING: "warning", VERIFIED: "success", REJECTED: "danger" } as const;
  return (
    <div className="flex flex-col gap-6">
      {threshold != null && (
        <Alert tone={amount > threshold ? (loan.collateral.some((c) => c.verification === "VERIFIED") ? "success" : "warning") : "info"}>
          {amount > threshold
            ? `Product rule: verified collateral required for amounts above ${fmt.money(threshold)}.`
            : `Collateral not required (amount is within ${fmt.money(threshold)}).`}
        </Alert>
      )}
      <Card>
        <CardHeader
          actions={
            editable ? (
              <Button size="small" variant="tertiary" iconBefore={<Plus className="size-4" />} onClick={() => setAdding(true)}>
                Add collateral
              </Button>
            ) : undefined
          }
        >
          <CardTitle>Collateral</CardTitle>
        </CardHeader>
        <CardContent>
          {loan.collateral.length ? (
            <Table>
              <TableHead>
                <TableRow>
                  <TableHeaderCell>Type</TableHeaderCell>
                  <TableHeaderCell>Description</TableHeaderCell>
                  <TableHeaderCell numeric>Valuation</TableHeaderCell>
                  <TableHeaderCell>Lien</TableHeaderCell>
                  <TableHeaderCell>Verification</TableHeaderCell>
                  {editable && <TableHeaderCell>Actions</TableHeaderCell>}
                </TableRow>
              </TableHead>
              <TableBody>
                {loan.collateral.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>{fmt.lookup("collateralTypes", c.typeCode)}</TableCell>
                    <TableCell>{c.description}</TableCell>
                    <TableCell numeric>{fmt.money(c.valuation)}</TableCell>
                    <TableCell>{c.lienStatus.charAt(0) + c.lienStatus.slice(1).toLowerCase()}</TableCell>
                    <TableCell>
                      <StatusBadge status={c.verification} tones={verifTones} />
                    </TableCell>
                    {editable && (
                      <TableCell>
                        <div className="flex gap-2">
                          {c.verification !== "VERIFIED" && (
                            <Button size="small" variant="tertiary" iconBefore={<CheckCircle2 className="size-4" />} onClick={() => void run("setCollateralVerification", [loan.id, c.id, "VERIFIED"])}>
                              Verify
                            </Button>
                          )}
                          {c.verification !== "REJECTED" && (
                            <Button size="small" variant="text" iconBefore={<XCircle className="size-4" />} onClick={() => void run("setCollateralVerification", [loan.id, c.id, "REJECTED"])}>
                              Reject
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <EmptyState title="No collateral recorded" />
          )}
        </CardContent>
      </Card>
      {adding && <CollateralDialog loan={loan} open={adding} onOpenChange={setAdding} />}
    </div>
  );
}

// -- Schedule -------------------------------------------------------------------------------

export function ScheduleTab({ loan }: { loan: Loan }) {
  const db = useDb();
  const fmt = useFormat();
  const versions = loan.schedules;
  const [version, setVersion] = useState(String(versions[versions.length - 1]?.version ?? 0));
  const schedule = versions.find((s) => String(s.version) === version) ?? versions[versions.length - 1];
  if (!schedule) return <EmptyState title="No schedule yet" description="A schedule preview is generated when the application is submitted." />;
  const isActive = schedule === versions[versions.length - 1];
  const pos = loan.disbursement && schedule.version > 0 ? computePositionForSchedule(db, loan, schedule) : undefined;
  return (
    <div className="flex flex-col gap-4">
      {versions.length > 1 && (
        <SegmentedControl
          label="Schedule version"
          value={version}
          onChange={setVersion}
          options={versions.map((s) => ({ value: String(s.version), label: s.version === 0 ? "Preview" : `v${s.version}` }))}
        />
      )}
      <div className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
        <Badge tone={isActive ? "success" : "neutral"}>{isActive ? "Active" : "Superseded"}</Badge>
        <span>
          {schedule.reason} · {fmt.money(schedule.principal)} at {fmt.percent(schedule.annualRate)} p.a. · {schedule.tenure} installments from {fmt.date(schedule.startDate)}
        </span>
      </div>
      {pos ? <InstallmentStateTable installments={pos.installments} /> : <ScheduleTable installments={schedule.installments} />}
    </div>
  );
}

// -- Repayments --------------------------------------------------------------------------------

export function RepaymentsTab({ loan }: { loan: Loan }) {
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const [reversing, setReversing] = useState<Repayment | null>(null);
  const canReverse = can("repayments.reverse");
  const columns: DataTableColumn<Repayment>[] = [
    { id: "date", header: "Date", accessor: "date", sortable: true, cell: (r) => fmt.date(r.date) },
    { id: "reference", header: "Reference", accessor: "reference", cell: (r) => <span className="font-semibold text-fg">{r.reference}</span> },
    { id: "kind", header: "Type", accessor: "kind", cell: (r) => (r.kind === "PAYOFF" ? "Payoff" : "Repayment") },
    { id: "method", header: "Method", accessor: (r) => fmt.lookup("paymentMethods", r.method) },
    { id: "amount", header: "Amount", numeric: true, accessor: "amount", cell: (r) => fmt.money(r.amount), csv: (r) => fmt.major(r.amount) },
    { id: "penalty", header: "Penalty", numeric: true, accessor: (r) => r.allocation.penalty, cell: (r) => fmt.money(r.allocation.penalty) },
    { id: "fee", header: "Fee", numeric: true, accessor: (r) => r.allocation.fee, cell: (r) => fmt.money(r.allocation.fee) },
    { id: "interest", header: "Interest", numeric: true, accessor: (r) => r.allocation.interest, cell: (r) => fmt.money(r.allocation.interest) },
    { id: "principal", header: "Principal", numeric: true, accessor: (r) => r.allocation.principal, cell: (r) => fmt.money(r.allocation.principal) },
    {
      id: "status",
      header: "Status",
      accessor: "status",
      cell: (r) => (
        <div>
          <StatusBadge status={r.status} tones={repaymentTones} />
          {r.reversal && <span className="mt-1 block text-xs text-fg-subtle">{r.reversal.reason}</span>}
        </div>
      ),
    },
    ...(canReverse
      ? [
          {
            id: "actions",
            header: "",
            exportable: false,
            cell: (r: Repayment) =>
              r.status === "POSTED" ? (
                <Button size="small" variant="text" iconBefore={<RotateCcw className="size-4" />} onClick={() => setReversing(r)}>
                  Reverse
                </Button>
              ) : null,
          } satisfies DataTableColumn<Repayment>,
        ]
      : []),
  ];
  return (
    <>
      <DataTable
        label="Repayments"
        columns={columns}
        data={[...loan.repayments].sort((a, b) => b.date.localeCompare(a.date))}
        getRowId={(r) => r.id}
        exportFilename={`${loan.ref}-repayments.csv`}
        emptyState={<EmptyState title="No repayments posted" />}
      />
      <ReverseDialog loan={loan} repayment={reversing} onClose={() => setReversing(null)} />
    </>
  );
}

// -- Statement ------------------------------------------------------------------------------------

export function StatementTab({ loan }: { loan: Loan }) {
  const db = useDb();
  const fmt = useFormat();
  const [from, setFrom] = useState(loan.disbursement?.date ?? "");
  const [to, setTo] = useState(fmt.businessDate);
  const lines = loanStatement(db, loan, from || undefined, to || undefined);
  const columns: DataTableColumn<StatementLine & { idx: number }>[] = [
    { id: "date", header: "Date", accessor: "date", cell: (l) => fmt.date(l.date) },
    { id: "description", header: "Description", accessor: "description", cell: (l) => <span className={l.reversed ? "text-fg-subtle line-through" : undefined}>{l.description}</span> },
    { id: "scheduled", header: "Scheduled due", numeric: true, accessor: (l) => l.scheduled ?? 0, cell: (l) => (l.scheduled ? fmt.money(l.scheduled) : ""), csv: (l) => (l.scheduled ? fmt.major(l.scheduled) : "") },
    { id: "debit", header: "Debit", numeric: true, accessor: "debit", cell: (l) => (l.debit ? fmt.money(l.debit) : ""), csv: (l) => (l.debit ? fmt.major(l.debit) : "") },
    { id: "credit", header: "Credit", numeric: true, accessor: "credit", cell: (l) => (l.credit ? fmt.money(l.credit) : ""), csv: (l) => (l.credit ? fmt.major(l.credit) : "") },
    { id: "balance", header: "Balance", numeric: true, accessor: "balance", cell: (l) => fmt.money(l.balance), csv: (l) => fmt.major(l.balance) },
  ];
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-4 print:hidden">
        <Field label="From">
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="To">
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Button variant="tertiary" iconBefore={<Printer className="size-4" />} onClick={() => window.print()}>
          Print
        </Button>
      </div>
      <DataTable
        label={`Statement for ${loan.ref}`}
        columns={columns}
        data={lines.map((l, idx) => ({ ...l, idx }))}
        getRowId={(l) => String(l.idx)}
        paginate={false}
        exportFilename={`${loan.ref}-statement.csv`}
        emptyState={<EmptyState title="No entries in this period" />}
      />
    </div>
  );
}

// -- Collections ------------------------------------------------------------------------------------

export function CollectionsTab({ loan }: { loan: Loan }) {
  const fmt = useFormat();
  return (
    <Grid columns={{ base: 1, lg: 2 }} gap="medium">
      <Card>
        <CardHeader>
          <CardTitle>Collection activity</CardTitle>
        </CardHeader>
        <CardContent>
          <ActivityFeed
            label="Collection activity"
            emptyMessage="No collection activity logged."
            items={loan.collections.map((c) => ({
              id: c.id,
              actor: c.by,
              action: `${fmt.lookup("collectionChannels", c.channel)}: ${c.notes}`,
              timestamp: c.at,
              note: c.nextFollowUp ? `Next follow-up ${fmt.date(c.nextFollowUp)}` : undefined,
            }))}
            formatTimestamp={(d) => fmt.dateTime(d.toISOString())}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Promise-to-Pay</CardTitle>
        </CardHeader>
        <CardContent>
          {loan.promises.length ? (
            <Table>
              <TableHead>
                <TableRow>
                  <TableHeaderCell>Promise date</TableHeaderCell>
                  <TableHeaderCell numeric>Amount</TableHeaderCell>
                  <TableHeaderCell>Status</TableHeaderCell>
                  <TableHeaderCell>Recorded by</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {loan.promises.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell>{fmt.date(p.promiseDate)}</TableCell>
                    <TableCell numeric>{fmt.money(p.amount)}</TableCell>
                    <TableCell>
                      <StatusBadge status={p.status} tones={ptpTones} />
                    </TableCell>
                    <TableCell>{p.createdBy}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <EmptyState title="No promises recorded" />
          )}
        </CardContent>
      </Card>
    </Grid>
  );
}

// -- Audit -------------------------------------------------------------------------------------------

export function AuditTab({ loan }: { loan: Loan }) {
  const db = useDb();
  const fmt = useFormat();
  const entries = db.audit.filter((a) => a.entityId === loan.id || (a.entityId === loan.borrowerId && a.action.startsWith("BUREAU")));
  return (
    <AuditTrail
      items={entries.map((a) => ({
        id: a.id,
        actor: { name: a.actorName, role: a.actorRole },
        action: a.summary,
        type: a.action,
        timestamp: a.at,
        changes: a.changes,
        note: a.reason ? `Reason: ${a.reason}` : undefined,
        tone: a.outcome === "BLOCKED" ? "danger" : undefined,
      }))}
      formatTimestamp={(d) => fmt.dateTime(d.toISOString())}
    />
  );
}

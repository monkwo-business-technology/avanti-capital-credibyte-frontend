"use client";

import Link from "next/link";
import { useState } from "react";
import { AlertTriangle, CalendarClock, Handshake, PhoneCall, PlayCircle, TrendingDown } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  EmptyState,
  Field,
  Grid,
  Input,
  MiniBarList,
  Modal,
  ModuleHeader,
  Select,
  StatCard,
  StatusBadge,
  SubmitButton,
  Textarea,
  type DataTableColumn,
  type Tone,
} from "@credigit/web-ui";

import { agingBucketFor, isServicing, positionOf } from "@/lib/domain/commands";
import { portfolioSummary } from "@/lib/domain/portfolio";
import type { Loan, PromiseToPay } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, useRun } from "@/lib/store/hooks";
import { loanStatusLabels, loanStatusTones, ptpTones } from "@/lib/ui/status";

type Row = Loan & {
  borrowerName: string;
  overdue: number;
  dpd: number;
  penalty: number;
  bucket: string;
  bucketTone: Tone;
  lastActivity?: Loan["collections"][number];
  nextFollowUp?: string;
  openPtp?: PromiseToPay;
};

type PtpRow = PromiseToPay & { loanId: string; loanRef: string; borrowerName: string };

export function CollectionsView() {
  const db = useDb();
  const fmt = useFormat();
  const run = useRun();
  const { can } = useCurrentUser();
  const [activityFor, setActivityFor] = useState<Row | null>(null);
  const [ptpFor, setPtpFor] = useState<Row | null>(null);
  const [escalateFor, setEscalateFor] = useState<Row | null>(null);

  const summary = portfolioSummary(db);
  const rows: Row[] = db.loans
    .filter(isServicing)
    .map((l) => {
      const pos = positionOf(db, l)!;
      const bucket = agingBucketFor(db.config, pos.maxDpd);
      const followUps = l.collections.map((c) => c.nextFollowUp).filter((d): d is string => !!d && d >= fmt.businessDate).sort();
      return {
        ...l,
        borrowerName: db.borrowers.find((b) => b.id === l.borrowerId)?.name ?? "—",
        overdue: pos.overdueAmount,
        dpd: pos.maxDpd,
        penalty: pos.penaltyOutstanding,
        bucket: bucket?.label ?? "—",
        bucketTone: (bucket?.tone ?? "neutral") as Tone,
        lastActivity: l.collections[0],
        nextFollowUp: followUps[0],
        openPtp: l.promises.find((p) => p.status === "OPEN"),
      };
    })
    .filter((r) => r.overdue > 0 || r.status === "DELINQUENT" || r.status === "IN_ARREARS");

  const ptps: PtpRow[] = db.loans.flatMap((l) => l.promises.map((p) => ({ ...p, loanId: l.id, loanRef: l.ref, borrowerName: db.borrowers.find((b) => b.id === l.borrowerId)?.name ?? "—" })));
  const parPct = summary.outstandingPrincipal ? (summary.parPrincipal / summary.outstandingPrincipal) * 100 : 0;

  const columns: DataTableColumn<Row>[] = [
    {
      id: "ref",
      header: "Loan",
      accessor: "ref",
      sortable: true,
      cell: (r) => (
        <div>
          <Link href={`/loans/${r.id}`} className="whitespace-nowrap font-semibold text-link hover:underline">
            {r.ref}
          </Link>
          <div className="text-sm text-fg-muted">{r.borrowerName}</div>
        </div>
      ),
    },
    { id: "borrower", header: "Borrower", accessor: "borrowerName", hidden: true },
    { id: "status", header: "Status", accessor: (r) => loanStatusLabels[r.status], cell: (r) => <StatusBadge status={r.status} tones={loanStatusTones} label={loanStatusLabels[r.status]} /> },
    { id: "overdue", header: "Overdue", accessor: "overdue", numeric: true, sortable: true, cell: (r) => fmt.money(r.overdue), csv: (r) => fmt.major(r.overdue) },
    { id: "dpd", header: "DPD", accessor: "dpd", numeric: true, sortable: true },
    { id: "bucket", header: "Bucket", accessor: "bucket", cell: (r) => <Badge tone={r.bucketTone}>{r.bucket}</Badge> },
    { id: "penalty", header: "Penalty", accessor: "penalty", numeric: true, sortable: true, cell: (r) => fmt.money(r.penalty), csv: (r) => fmt.major(r.penalty) },
    {
      id: "last",
      header: "Last activity",
      accessor: (r) => r.lastActivity?.at ?? "",
      cell: (r) =>
        r.lastActivity ? (
          <div className="max-w-64">
            <div className="text-sm font-semibold text-fg">
              {fmt.lookup("collectionChannels", r.lastActivity.channel)} · {fmt.date(r.lastActivity.at)}
            </div>
            <div className="truncate text-sm text-fg-muted">{r.lastActivity.notes}</div>
          </div>
        ) : (
          <span className="text-sm text-fg-subtle">None</span>
        ),
    },
    { id: "follow", header: "Next follow-up", accessor: (r) => r.nextFollowUp ?? "", sortable: true, cell: (r) => fmt.date(r.nextFollowUp) },
    { id: "escalation", header: "Escalation", accessor: (r) => r.escalations?.[0]?.level ?? "", cell: (r) => (r.escalations?.[0] ? <Badge tone="warning">{fmt.lookup("escalationLevels", r.escalations[0].level)}</Badge> : "—") },
    { id: "ptp", header: "Open PTP", accessor: (r) => r.openPtp?.amount ?? 0, cell: (r) => (r.openPtp ? `${fmt.money(r.openPtp.amount)} by ${fmt.date(r.openPtp.promiseDate)}` : "—") },
    {
      id: "actions",
      header: "Actions",
      exportable: false,
      cell: (r) =>
        can("collections.manage") ? (
          <div className="flex gap-2">
            <Button size="small" variant="tertiary" onClick={() => setActivityFor(r)}>
              Log activity
            </Button>
            <Button size="small" variant="tertiary" onClick={() => setPtpFor(r)}>
              Record PTP
            </Button>
            <Button size="small" variant="tertiary" onClick={() => setEscalateFor(r)}>
              Escalate
            </Button>
          </div>
        ) : null,
    },
  ];

  const ptpColumns: DataTableColumn<PtpRow>[] = [
    {
      id: "loan",
      header: "Loan",
      accessor: "loanRef",
      cell: (r) => (
        <Link href={`/loans/${r.loanId}`} className="font-semibold text-link hover:underline">
          {r.loanRef}
        </Link>
      ),
    },
    { id: "borrower", header: "Borrower", accessor: "borrowerName" },
    { id: "amount", header: "Promised", accessor: "amount", numeric: true, cell: (r) => fmt.money(r.amount), csv: (r) => fmt.major(r.amount) },
    { id: "date", header: "Promise date", accessor: "promiseDate", sortable: true, cell: (r) => fmt.date(r.promiseDate) },
    { id: "status", header: "Status", accessor: "status", cell: (r) => <StatusBadge status={r.status} tones={ptpTones} /> },
    { id: "by", header: "Recorded by", accessor: "createdBy", cell: (r) => `${r.createdBy}, ${fmt.date(r.createdAt)}` },
  ];

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<PhoneCall className="size-6" />}
        eyebrow={`Business date ${fmt.date(fmt.businessDate)}`}
        title="Collections"
        description="Overdue accounts by aging bucket, collection activities and Promise-to-Pay commitments."
        actions={
          can("collections.delinquency.run") ? (
            <Button variant="secondary" iconBefore={<PlayCircle className="size-4" />} onClick={() => void run("evaluateDelinquency", [])}>
              Run delinquency evaluation
            </Button>
          ) : undefined
        }
      />
      <Grid columns={{ base: 1, sm: 2, xl: 4 }} gap="medium">
        <StatCard label="Delinquent loans" value={String(summary.countsByStatus.DELINQUENT ?? 0)} hint={`${rows.length} account(s) with arrears`} tone="danger" icon={<AlertTriangle className="size-5" />} />
        <StatCard label="Total overdue" value={fmt.compact(summary.overdue)} hint="Past grace period" tone="warning" icon={<TrendingDown className="size-5" />} />
        <StatCard label="Portfolio at risk" value={fmt.percent(Number(parPct.toFixed(1)))} hint={`${fmt.compact(summary.parPrincipal)} principal at risk`} tone="danger" icon={<CalendarClock className="size-5" />} />
        <StatCard label="Open promises" value={String(ptps.filter((p) => p.status === "OPEN").length)} hint={fmt.money(ptps.filter((p) => p.status === "OPEN").reduce((a, p) => a + p.amount, 0))} tone="info" icon={<Handshake className="size-5" />} />
      </Grid>
      <Grid columns={{ base: 1, lg: 3 }} gap="medium">
        <Card>
          <CardHeader>
            <CardTitle>Aging buckets</CardTitle>
          </CardHeader>
          <CardContent>
            <MiniBarList
              label="Outstanding principal by aging bucket"
              sort={false}
              showRank={false}
              items={summary.buckets.map((b) => ({ label: b.label, value: fmt.major(b.principal), meta: `${b.count} loan(s) · ${fmt.money(b.overdue)} overdue`, tone: b.tone as Tone }))}
              valueFormatter={(v) => fmt.compact(fmt.toMinor(v))}
            />
          </CardContent>
        </Card>
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Promise-to-Pay register</CardTitle>
          </CardHeader>
          <CardContent>
            <DataTable
              label="Promise-to-Pay register"
              columns={ptpColumns}
              data={ptps}
              getRowId={(r) => r.id}
              filters={[{ id: "status", label: "Status" }]}
              defaultSort={{ id: "date", direction: "asc" }}
              emptyState={<EmptyState title="No promises recorded" />}
            />
          </CardContent>
        </Card>
      </Grid>
      <Card>
        <CardHeader>
          <CardTitle>Accounts in arrears</CardTitle>
        </CardHeader>
        <CardContent>
          <DataTable
            label="Accounts in arrears"
            columns={columns}
            data={rows}
            getRowId={(r) => r.id}
            searchable
            filters={[{ id: "bucket", label: "Bucket" }]}
            defaultSort={{ id: "dpd", direction: "desc" }}
            exportFilename="arrears.csv"
            emptyState={<EmptyState title="No arrears" description="Every servicing loan is current." />}
          />
        </CardContent>
      </Card>
      {activityFor && <ActivityModal row={activityFor} onClose={() => setActivityFor(null)} />}
      {ptpFor && <PtpModal row={ptpFor} onClose={() => setPtpFor(null)} />}
      {escalateFor && <EscalateModal row={escalateFor} onClose={() => setEscalateFor(null)} />}
    </div>
  );
}

function ActivityModal({ row, onClose }: { row: Row; onClose: () => void }) {
  const fmt = useFormat();
  const run = useRun();
  const channels = fmt.options("collectionChannels");
  const [channel, setChannel] = useState(channels[0]?.value ?? "");
  const [notes, setNotes] = useState("");
  const [nextFollowUp, setNextFollowUp] = useState("");
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Log collection activity"
      description={`${row.ref} — ${row.borrowerName} · ${fmt.money(row.overdue)} overdue`}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton
            onClick={async () => {
              if (await run("logCollectionActivity", [row.id, { channel, notes, nextFollowUp: nextFollowUp || undefined }])) onClose();
            }}
          >
            Save activity
          </SubmitButton>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Channel" required>
          <Select value={channel} onChange={(e) => setChannel(e.target.value)} options={channels} />
        </Field>
        <Field label="Notes" required>
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} />
        </Field>
        <Field label="Next follow-up" optional>
          <Input type="date" value={nextFollowUp} min={fmt.businessDate} onChange={(e) => setNextFollowUp(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function PtpModal({ row, onClose }: { row: Row; onClose: () => void }) {
  const fmt = useFormat();
  const run = useRun();
  const [amount, setAmount] = useState(String(fmt.major(row.overdue)));
  const [date, setDate] = useState("");
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Record Promise-to-Pay"
      description={`${row.ref} — ${row.borrowerName} · ${fmt.money(row.overdue)} overdue`}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton
            onClick={async () => {
              if (await run("recordPromise", [row.id, { amount: fmt.toMinor(Number(amount)), promiseDate: date }])) onClose();
            }}
          >
            Record promise
          </SubmitButton>
        </>
      }
    >
      <Grid columns={{ base: 1, sm: 2 }} gap="medium">
        <Field label="Promised amount" required>
          <Input type="number" min={0} numeric prefix={fmt.currencySymbol} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Promise date" required>
          <Input type="date" value={date} min={fmt.businessDate} onChange={(e) => setDate(e.target.value)} />
        </Field>
      </Grid>
    </Modal>
  );
}

function EscalateModal({ row, onClose }: { row: Row; onClose: () => void }) {
  const fmt = useFormat();
  const run = useRun();
  const levels = fmt.options("escalationLevels");
  const [level, setLevel] = useState(levels[0]?.value ?? "");
  const [reason, setReason] = useState("");
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Escalate account"
      description={`${row.ref} — ${row.borrowerName} · ${fmt.money(row.overdue)} overdue, ${row.dpd} DPD`}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton
            onClick={async () => {
              if (await run("escalateLoan", [row.id, { level, reason }])) onClose();
            }}
          >
            Escalate
          </SubmitButton>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Escalate to" required>
          <Select value={level} onChange={(e) => setLevel(e.target.value)} options={levels} />
        </Field>
        <Field label="Reason" required>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />
        </Field>
      </div>
    </Modal>
  );
}

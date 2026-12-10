"use client";

import Link from "next/link";
import { Banknote, CheckCircle2, XCircle } from "lucide-react";
import { Button, Card, CardContent, CardHeader, CardTitle, Chip, ChipList, DataTable, EmptyState, Grid, ModuleHeader, StatCard, type DataTableColumn } from "@credigit/web-ui";

import { addDays } from "@/lib/domain/dates";
import { ruleNumber } from "@/lib/domain/rules";
import { disbursementReadiness } from "@/lib/domain/commands";
import { upfrontFees } from "@/lib/domain/schedule";
import type { Loan } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat } from "@/lib/store/hooks";

type QueueRow = Loan & { borrowerName: string; amount: number; fees: number; ready: boolean; checks: ReturnType<typeof disbursementReadiness> };
type DoneRow = Loan & { borrowerName: string; d: NonNullable<Loan["disbursement"]>; channelLabel: string };

export function DisbursementsView() {
  const db = useDb();
  const fmt = useFormat();
  const { can } = useCurrentUser();

  const queue: QueueRow[] = db.loans
    .filter((l) => l.status === "APPROVED")
    .map((l) => {
      const checks = disbursementReadiness(db, l);
      const amount = l.approvedAmount ?? l.requestedAmount;
      return { ...l, borrowerName: db.borrowers.find((b) => b.id === l.borrowerId)?.name ?? "—", amount, fees: upfrontFees(db.config, amount, l.terms.fees), checks, ready: checks.every((c) => c.ok) };
    });

  const done: DoneRow[] = db.loans
    .filter((l) => l.disbursement)
    .map((l) => ({ ...l, borrowerName: db.borrowers.find((b) => b.id === l.borrowerId)?.name ?? "—", d: l.disbursement!, channelLabel: fmt.lookup("disbursementChannels", l.disbursement!.channel) }));

  const windowDays = ruleNumber(db.config, "dashboard.disbursements.windowDays");
  const windowStart = addDays(fmt.businessDate, -windowDays);
  const thisMonth = done.filter((r) => r.d.date > windowStart && r.d.date <= fmt.businessDate);

  const queueColumns: DataTableColumn<QueueRow>[] = [
    { id: "ref", header: "Loan", accessor: "ref", cell: (r) => <span className="whitespace-nowrap font-semibold">{r.ref}</span> },
    { id: "borrower", header: "Borrower", accessor: "borrowerName" },
    { id: "product", header: "Product", accessor: "productName" },
    { id: "amount", header: "Approved", accessor: "amount", numeric: true, cell: (r) => fmt.money(r.amount) },
    { id: "net", header: "Net to release", accessor: (r) => r.amount - r.fees, numeric: true, cell: (r) => fmt.money(r.amount - r.fees) },
    {
      id: "checks",
      header: "Readiness",
      accessor: (r) => (r.ready ? "Ready" : "Blocked"),
      cell: (r) => (
        <ChipList>
          {r.checks.map((c) => (
            <Chip key={c.label} size="small" tone={c.ok ? "success" : "danger"} icon={c.ok ? <CheckCircle2 className="size-3.5" /> : <XCircle className="size-3.5" />}>
              {c.label}
            </Chip>
          ))}
        </ChipList>
      ),
    },
    {
      id: "action",
      header: "Action",
      exportable: false,
      cell: (r) =>
        can("disbursements.execute") ? (
          <Button as={Link} href={`/loans/${r.id}`} size="small" variant={r.ready ? "primary" : "tertiary"}>
            {r.ready ? "Disburse" : "Review"}
          </Button>
        ) : (
          <Button as={Link} href={`/loans/${r.id}`} size="small" variant="tertiary">
            View
          </Button>
        ),
    },
  ];

  const doneColumns: DataTableColumn<DoneRow>[] = [
    { id: "date", header: "Date", accessor: (r) => r.d.date, sortable: true, cell: (r) => fmt.date(r.d.date) },
    { id: "ref", header: "Loan", accessor: "ref", sortable: true, cell: (r) => <span className="whitespace-nowrap font-semibold">{r.ref}</span> },
    { id: "borrower", header: "Borrower", accessor: "borrowerName", sortable: true },
    { id: "gross", header: "Gross", accessor: (r) => r.d.gross, numeric: true, sortable: true, cell: (r) => fmt.money(r.d.gross), csv: (r) => fmt.major(r.d.gross) },
    { id: "fees", header: "Upfront fees", accessor: (r) => r.d.fees, numeric: true, cell: (r) => fmt.money(r.d.fees), csv: (r) => fmt.major(r.d.fees) },
    { id: "net", header: "Net released", accessor: (r) => r.d.net, numeric: true, cell: (r) => fmt.money(r.d.net), csv: (r) => fmt.major(r.d.net) },
    { id: "channel", header: "Channel", accessor: "channelLabel" },
    { id: "reference", header: "Reference", accessor: (r) => r.d.reference, cell: (r) => <span className="font-mono text-sm">{r.d.reference}</span> },
    { id: "by", header: "Disbursed by", accessor: (r) => r.d.by },
  ];

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader icon={<Banknote className="size-6" />} eyebrow="Lending" title="Disbursements" description="Approved loans awaiting funds release, with pre-disbursement checks, and the disbursement register." />
      <Grid columns={{ base: 1, sm: 3 }} gap="medium">
        <StatCard label="Awaiting disbursement" value={String(queue.length)} hint={fmt.money(queue.reduce((a, r) => a + r.amount, 0))} icon={<Banknote className="size-5" />} />
        <StatCard label="Ready to release" value={String(queue.filter((r) => r.ready).length)} hint="All checks satisfied" tone="success" icon={<CheckCircle2 className="size-5" />} />
        <StatCard label={`Disbursed, last ${windowDays} days`} value={fmt.compact(thisMonth.reduce((a, r) => a + r.d.gross, 0))} hint={`${thisMonth.length} loan(s)`} tone="accent" icon={<Banknote className="size-5" />} />
      </Grid>
      <Card>
        <CardHeader>
          <CardTitle>Disbursement queue</CardTitle>
        </CardHeader>
        <CardContent>
          <DataTable
            label="Disbursement queue"
            columns={queueColumns}
            data={queue}
            getRowId={(r) => r.id}
            paginate={false}
            emptyState={<EmptyState title="Nothing to disburse" description="Approved loans appear here until funds are released or the loan is cancelled." />}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Disbursement register</CardTitle>
        </CardHeader>
        <CardContent>
          <DataTable
            label="Disbursement register"
            columns={doneColumns}
            data={done}
            getRowId={(r) => r.id}
            getRowHref={(r) => `/loans/${r.id}`}
            linkComponent={Link}
            searchable
            defaultSort={{ id: "date", direction: "desc" }}
            exportFilename="disbursements.csv"
          />
        </CardContent>
      </Card>
    </div>
  );
}

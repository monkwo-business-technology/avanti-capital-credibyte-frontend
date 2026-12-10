"use client";

import Link from "next/link";
import { useState } from "react";
import { HandCoins, ReceiptText, Undo2, Wallet } from "lucide-react";
import {
  Alert,
  Button,
  Card,
  CardContent,
  DataTable,
  EmptyState,
  Field,
  Grid,
  Input,
  Modal,
  ModuleHeader,
  Select,
  StatCard,
  StatusBadge,
  SubmitButton,
  type DataTableColumn,
} from "@credigit/web-ui";

import { addDays } from "@/lib/domain/dates";
import { ruleNumber } from "@/lib/domain/rules";
import { isServicing, positionOf } from "@/lib/domain/commands";
import type { Repayment } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, useRun } from "@/lib/store/hooks";
import { repaymentTones } from "@/lib/ui/status";
import { PaymentInstructionsQueue } from "./payment-instructions";

type Row = Repayment & { loanId: string; loanRef: string; borrowerName: string; methodLabel: string };

export function RepaymentsView() {
  const db = useDb();
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const [open, setOpen] = useState(false);

  const rows: Row[] = db.loans.flatMap((l) =>
    l.repayments.map((r) => ({
      ...r,
      loanId: l.id,
      loanRef: l.ref,
      borrowerName: db.borrowers.find((b) => b.id === l.borrowerId)?.name ?? "—",
      methodLabel: fmt.lookup("paymentMethods", r.method),
    })),
  );

  const posted = rows.filter((r) => r.status === "POSTED");
  const windowDays = ruleNumber(db.config, "dashboard.repayments.windowDays");
  const windowStart = addDays(fmt.businessDate, -windowDays);
  const thisMonth = posted.filter((r) => r.date > windowStart && r.date <= fmt.businessDate);
  const sumAlloc = (k: keyof Repayment["allocation"]) => posted.reduce((a, r) => a + r.allocation[k], 0);

  const money = (get: (r: Row) => number) => ({ accessor: get, numeric: true, sortable: true, cell: (r: Row) => fmt.money(get(r)), csv: (r: Row) => fmt.major(get(r)) });
  const columns: DataTableColumn<Row>[] = [
    { id: "date", header: "Date", accessor: "date", sortable: true, cell: (r) => <span className="whitespace-nowrap">{fmt.date(r.date)}</span> },
    {
      id: "loan",
      header: "Loan",
      accessor: "loanRef",
      sortable: true,
      cell: (r) => (
        <Link href={`/loans/${r.loanId}`} className="whitespace-nowrap font-semibold text-link hover:underline">
          {r.loanRef}
        </Link>
      ),
    },
    { id: "borrower", header: "Borrower", accessor: "borrowerName", sortable: true },
    { id: "reference", header: "Reference", accessor: "reference", cell: (r) => <span className="font-mono text-sm">{r.reference}</span> },
    { id: "method", header: "Method", accessor: "methodLabel" },
    { id: "amount", header: "Amount", ...money((r) => r.amount) },
    { id: "penalty", header: "Penalty", ...money((r) => r.allocation.penalty) },
    { id: "fee", header: "Fee", ...money((r) => r.allocation.fee) },
    { id: "interest", header: "Interest", ...money((r) => r.allocation.interest) },
    { id: "principal", header: "Principal", ...money((r) => r.allocation.principal) },
    { id: "advance", header: "Advance", ...money((r) => r.allocation.advance) },
    { id: "kind", header: "Type", accessor: (r) => (r.kind === "PAYOFF" ? "Payoff" : "Regular") },
    {
      id: "status",
      header: "Status",
      accessor: "status",
      cell: (r) => (
        <div>
          <StatusBadge status={r.status} tones={repaymentTones} />
          {r.reversal && <div className="mt-1 text-xs text-fg-muted">{r.reversal.reason}</div>}
        </div>
      ),
    },
    { id: "by", header: "Posted by", accessor: "postedBy" },
  ];

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<ReceiptText className="size-6" />}
        eyebrow="Lending"
        title="Repayments"
        description="Every posted and reversed repayment, with its allocation across penalty, fee, interest and principal per the product waterfall."
        actions={
          can("repayments.post") ? (
            <Button iconBefore={<HandCoins className="size-4" />} onClick={() => setOpen(true)}>
              Post a repayment
            </Button>
          ) : undefined
        }
      />
      <PaymentInstructionsQueue />
      <Grid columns={{ base: 1, sm: 2, xl: 4 }} gap="medium">
        <StatCard label={`Collected, last ${windowDays} days`} value={fmt.compact(thisMonth.reduce((a, r) => a + r.amount, 0))} hint={`${thisMonth.length} payment(s)`} icon={<Wallet className="size-5" />} />
        <StatCard label="Principal collected" value={fmt.compact(sumAlloc("principal"))} hint="All time" tone="accent" icon={<HandCoins className="size-5" />} />
        <StatCard label="Interest, fees & penalties" value={fmt.compact(sumAlloc("interest") + sumAlloc("fee") + sumAlloc("penalty"))} hint="All time" tone="success" icon={<ReceiptText className="size-5" />} />
        <StatCard label="Reversed payments" value={String(rows.length - posted.length)} hint="Kept on record, excluded from balances" tone="warning" icon={<Undo2 className="size-5" />} />
      </Grid>
      <Card>
        <CardContent>
          <DataTable
            label="Repayments"
            columns={columns}
            data={rows}
            getRowId={(r) => r.id}
            searchable
            searchPlaceholder="Search reference, loan or borrower…"
            filters={[
              { id: "status", label: "Status" },
              { id: "method", label: "Method" },
              { id: "kind", label: "Type" },
            ]}
            defaultSort={{ id: "date", direction: "desc" }}
            exportFilename="repayments.csv"
            emptyState={<EmptyState title="No repayments" description="Repayments posted to loans appear here." />}
          />
        </CardContent>
      </Card>
      {open && <PostRepaymentModal open={open} onOpenChange={setOpen} />}
    </div>
  );
}

function PostRepaymentModal({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const db = useDb();
  const fmt = useFormat();
  const run = useRun();
  const loans = db.loans.filter(isServicing);
  const methods = fmt.options("paymentMethods");
  const [loanId, setLoanId] = useState("");
  const [date, setDate] = useState(fmt.businessDate);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState(methods[0]?.value ?? "");
  const [reference, setReference] = useState("");
  const loan = loans.find((l) => l.id === loanId);
  const pos = loan ? positionOf(db, loan) : undefined;

  const submit = async () => {
    if (!loanId) return;
    const r = await run("postRepayment", [loanId, { date, amount: fmt.toMinor(Number(amount)), method, reference }]);
    if (r) onOpenChange(false);
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Post a repayment"
      description="Funds are allocated using the loan's contracted waterfall."
      footer={
        <>
          <Button variant="tertiary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <SubmitButton onClick={submit}>Post repayment</SubmitButton>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Loan" required>
          <Select
            placeholder="Select a loan in servicing"
            value={loanId}
            onChange={(e) => setLoanId(e.target.value)}
            options={loans.map((l) => ({ value: l.id, label: `${l.ref} — ${db.borrowers.find((b) => b.id === l.borrowerId)?.name ?? ""}` }))}
          />
        </Field>
        {pos && (
          <Alert tone={pos.overdueAmount > 0 ? "warning" : "info"}>
            {pos.overdueAmount > 0 ? `${fmt.money(pos.overdueAmount)} overdue (${pos.maxDpd} DPD). ` : ""}
            Next installment {pos.nextDue ? `#${pos.nextDue.no} due ${fmt.date(pos.nextDue.dueDate)}: ${fmt.money(pos.nextDue.outstanding)}` : "—"}.
          </Alert>
        )}
        <Grid columns={{ base: 1, sm: 2 }} gap="medium">
          <Field label="Payment date" required>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} max={fmt.businessDate} />
          </Field>
          <Field label="Amount" required>
            <Input type="number" min={0} numeric prefix={fmt.currencySymbol} value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="Payment method" required>
            <Select value={method} onChange={(e) => setMethod(e.target.value)} options={methods} />
          </Field>
          <Field label="External reference" required description="Must be unique for the loan">
            <Input value={reference} onChange={(e) => setReference(e.target.value)} />
          </Field>
        </Grid>
      </div>
    </Modal>
  );
}

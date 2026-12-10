"use client";

import Link from "next/link";
import { useState } from "react";
import { Check, X } from "lucide-react";
import { Button, Card, CardContent, CardHeader, CardTitle, DataTable, Field, Modal, SubmitButton, Textarea, type DataTableColumn } from "@credigit/web-ui";

import { pendingPaymentInstructions } from "@/lib/domain/portal";
import type { Loan, PaymentInstruction } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, useRun } from "@/lib/store/hooks";

type Row = { loan: Loan; instruction: PaymentInstruction };

/** Operations queue: repayments borrowers initiated in the self-service portal, to confirm (post) or reject. */
export function PaymentInstructionsQueue() {
  const db = useDb();
  const fmt = useFormat();
  const run = useRun();
  const { can } = useCurrentUser();
  const [rejecting, setRejecting] = useState<Row | null>(null);
  const rows = pendingPaymentInstructions(db.loans);
  if (!can("repayments.post") || rows.length === 0) return null;
  const columns: DataTableColumn<Row>[] = [
    { id: "date", header: "Date", accessor: (r) => r.instruction.date, cell: (r) => fmt.date(r.instruction.date) },
    {
      id: "loan",
      header: "Loan",
      accessor: (r) => r.loan.ref,
      cell: (r) => (
        <Link href={`/loans/${r.loan.id}`} className="font-semibold text-link hover:underline">
          {r.loan.ref}
        </Link>
      ),
    },
    { id: "borrower", header: "Initiated by", accessor: (r) => r.instruction.initiatedBy },
    { id: "reference", header: "Reference", accessor: (r) => r.instruction.reference, cell: (r) => <span className="font-mono text-sm">{r.instruction.reference}</span> },
    { id: "method", header: "Method", accessor: (r) => fmt.lookup("paymentMethods", r.instruction.method) },
    { id: "amount", header: "Amount", numeric: true, accessor: (r) => r.instruction.amount, cell: (r) => fmt.money(r.instruction.amount) },
    {
      id: "actions",
      header: "",
      exportable: false,
      cell: (r) => (
        <div className="flex gap-1">
          <Button size="small" iconBefore={<Check className="size-4" />} onClick={() => void run("confirmPaymentInstruction", [r.loan.id, r.instruction.id])}>
            Confirm & post
          </Button>
          <Button size="small" variant="text" iconBefore={<X className="size-4" />} onClick={() => setRejecting(r)}>
            Reject
          </Button>
        </div>
      ),
    },
  ];
  return (
    <Card>
      <CardHeader>
        <CardTitle>Borrower-initiated payments awaiting confirmation</CardTitle>
      </CardHeader>
      <CardContent>
        <DataTable label="Borrower-initiated payments" columns={columns} data={rows} getRowId={(r) => r.instruction.id} />
      </CardContent>
      {rejecting && <RejectModal row={rejecting} onClose={() => setRejecting(null)} />}
    </Card>
  );
}

function RejectModal({ row, onClose }: { row: Row; onClose: () => void }) {
  const run = useRun();
  const [reason, setReason] = useState("");
  const submit = async () => {
    if (await run("rejectPaymentInstruction", [row.loan.id, row.instruction.id, reason])) onClose();
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Reject payment ${row.instruction.reference}`}
      description="Nothing is posted. The borrower sees the reason in their portal."
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton onClick={submit}>Reject payment</SubmitButton>
        </>
      }
    >
      <Field label="Reason" required>
        <Textarea value={reason} onChange={(e) => setReason(e.target.value)} />
      </Field>
    </Modal>
  );
}

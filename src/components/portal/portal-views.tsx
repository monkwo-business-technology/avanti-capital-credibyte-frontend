"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { FilePlus2, FileText, HandCoins, Send, Upload } from "lucide-react";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  DescriptionList,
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
  Tabs,
  type DataTableColumn,
} from "@credigit/web-ui";

import { ScheduleTable } from "@/components/views/loans/schedule-table";
import { RepaymentsTab, ScheduleTab, StatementTab } from "@/components/views/loans/loan-tabs";
import { isServicing, positionOf, previewSchedule, requiredDocuments, validateApplication } from "@/lib/domain/commands";
import type { Borrower, Loan, PaymentInstruction } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, useRun, useUploadDocument } from "@/lib/store/hooks";
import { DocumentFileLink } from "@/components/document-file-link";
import { kycTones, loanStatusLabels, loanStatusTones } from "@/lib/ui/status";

const instructionTones = { PENDING: "info", CONFIRMED: "success", REJECTED: "danger" } as const;

/** The signed-in borrower's record and loans (the API snapshot is already scoped; mock mode filters here). */
function useOwnRecord(): { borrower: Borrower | undefined; loans: Loan[] } {
  const db = useDb();
  const { user } = useCurrentUser();
  return useMemo(() => {
    const borrower = db.borrowers.find((b) => b.id === user?.borrowerId);
    return { borrower, loans: borrower ? db.loans.filter((l) => l.borrowerId === borrower.id) : [] };
  }, [db, user]);
}

// -- Home: my loans --------------------------------------------------------------------------------

export function PortalHome() {
  const db = useDb();
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const { borrower, loans } = useOwnRecord();
  if (!borrower) return null;
  const servicing = loans.filter(isServicing);
  const outstanding = servicing.reduce((a, l) => a + (positionOf(db, l)?.loanBalance ?? 0), 0);
  const overdue = servicing.reduce((a, l) => a + (positionOf(db, l)?.overdueAmount ?? 0), 0);
  const columns: DataTableColumn<Loan>[] = [
    {
      id: "ref",
      header: "Loan",
      accessor: "ref",
      cell: (l) => (
        <Link href={`/portal/loans/${l.id}`} className="font-semibold text-link hover:underline">
          {l.ref}
        </Link>
      ),
    },
    { id: "product", header: "Product", accessor: "productName" },
    { id: "amount", header: "Amount", numeric: true, accessor: (l) => l.approvedAmount ?? l.requestedAmount, cell: (l) => fmt.money(l.approvedAmount ?? l.requestedAmount) },
    { id: "outstanding", header: "Outstanding", numeric: true, accessor: (l) => positionOf(db, l)?.loanBalance ?? 0, cell: (l) => (isServicing(l) ? fmt.money(positionOf(db, l)?.loanBalance) : "") },
    { id: "status", header: "Status", accessor: "status", cell: (l) => <StatusBadge status={l.status} tones={loanStatusTones} label={loanStatusLabels[l.status]} /> },
  ];
  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<HandCoins className="size-6" />}
        eyebrow="Self-service"
        title={`Welcome, ${borrower.name}`}
        description="Your applications, loans, schedules and payments."
        actions={
          can("portal.applications.create") ? (
            <Link href="/portal/apply">
              <Button iconBefore={<FilePlus2 className="size-4" />}>Apply for a loan</Button>
            </Link>
          ) : undefined
        }
      />
      {borrower.kycStatus !== "VERIFIED" && (
        <Alert tone="warning" title="Your documents are not verified yet">
          Upload the required documents so we can verify your profile. <Link className="font-semibold underline" href="/portal/documents">Go to my documents</Link>
        </Alert>
      )}
      <Grid columns={{ base: 1, sm: 3 }} gap="medium">
        <StatCard label="Loans in repayment" value={String(servicing.length)} />
        <StatCard label="Total outstanding" value={fmt.money(outstanding)} tone="accent" />
        <StatCard label="Overdue" value={fmt.money(overdue)} tone={overdue > 0 ? "danger" : "success"} />
      </Grid>
      <Card>
        <CardContent>
          <DataTable label="My loans" columns={columns} data={loans} getRowId={(l) => l.id} emptyState={<EmptyState title="No loans yet" description="Applications you submit appear here." />} />
        </CardContent>
      </Card>
    </div>
  );
}

// -- Apply --------------------------------------------------------------------------------------------

export function PortalApply() {
  const db = useDb();
  const fmt = useFormat();
  const run = useRun();
  const router = useRouter();
  const { can } = useCurrentUser();
  const { borrower } = useOwnRecord();
  const [productId, setProductId] = useState("");
  const [amount, setAmount] = useState("");
  const [tenure, setTenure] = useState("");
  const [purpose, setPurpose] = useState("");
  const products = db.products.filter((p) => p.status === "ACTIVE" && p.borrowerType === borrower?.type);
  const product = products.find((p) => p.id === productId);
  const amountMinor = fmt.toMinor(Number(amount) || 0);
  const tenureN = Number(tenure) || 0;
  const input = { productId, amount: amountMinor, tenure: tenureN, purpose };
  const errors = borrower ? validateApplication(db, { ...input, borrowerId: borrower.id }) : [];
  const preview = product && amountMinor > 0 && tenureN > 0 ? previewSchedule(db, product, amountMinor, tenureN) : [];

  if (!borrower || !can("portal.applications.create")) return <EmptyState title="Applications are not available" description="Please contact your account officer." />;

  const save = async (submit: boolean) => {
    const r = await run("portalCreateApplication", [input, submit]);
    if (r?.id) router.push(`/portal/loans/${r.id}`);
  };

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader icon={<FilePlus2 className="size-6" />} eyebrow="Self-service" title="Apply for a loan" description="Choose a product, then review the indicative repayment schedule before you submit." />
      <Card>
        <CardContent>
          <Grid columns={{ base: 1, md: 2 }} gap="medium">
            <Field label="Loan product" required>
              <Select value={productId} onChange={(e) => setProductId(e.target.value)} placeholder="Select a product" options={products.map((p) => ({ value: p.id, label: p.name }))} />
            </Field>
            <Field label="Purpose" required>
              <Select value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="Select purpose" options={fmt.options("loanPurposes")} />
            </Field>
            <Field label="Amount" required description={product ? `${fmt.money(product.principalMin)} – ${fmt.money(product.principalMax)}` : undefined}>
              <Input inputMode="decimal" prefix={fmt.currencySymbol} value={amount} onChange={(e) => setAmount(e.target.value)} numeric placeholder="0.00" />
            </Field>
            <Field label="Tenure (installments)" required description={product ? `${product.tenureMin} – ${product.tenureMax} · ${fmt.lookup("repaymentFrequencies", product.frequency)}` : undefined}>
              <Input type="number" min={product?.tenureMin} max={product?.tenureMax} value={tenure} onChange={(e) => setTenure(e.target.value)} />
            </Field>
          </Grid>
          {product && <p className="mt-4 text-sm text-fg-muted">{product.description} Interest {fmt.percent(product.annualRate)} p.a.</p>}
        </CardContent>
      </Card>
      {amount && tenure && errors.length > 0 && (
        <Alert tone="danger" title="Please check your application">
          {errors.join(" ")}
        </Alert>
      )}
      {preview.length > 0 && errors.length === 0 && (
        <Card>
          <CardHeader>
            <CardTitle>Indicative schedule</CardTitle>
          </CardHeader>
          <CardContent>
            <ScheduleTable installments={preview} />
          </CardContent>
        </Card>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="tertiary" disabled={errors.length > 0} onClick={() => void save(false)}>
          Save as draft
        </Button>
        <Button iconBefore={<Send className="size-4" />} disabled={errors.length > 0} onClick={() => void save(true)}>
          Submit application
        </Button>
      </div>
    </div>
  );
}

// -- Documents --------------------------------------------------------------------------------------

export function PortalDocuments() {
  const db = useDb();
  const fmt = useFormat();
  const uploadDocument = useUploadDocument();
  const { can } = useCurrentUser();
  const { borrower } = useOwnRecord();
  const [typeCode, setTypeCode] = useState("");
  const [file, setFile] = useState<File | null>(null);
  if (!borrower) return null;
  const required = requiredDocuments(db.config, borrower.type);
  const latest = (t: string) => [...borrower.documents].reverse().find((d) => d.typeCode === t);
  const stored = [...borrower.documents].reverse().filter((d) => d.storageKey);
  const upload = async () => {
    if (!file || !typeCode) return;
    const r = await uploadDocument({ kind: "portal" }, file, { typeCode });
    if (r) setFile(null);
  };
  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader icon={<FileText className="size-6" />} eyebrow="Self-service" title="My documents" description="Upload the documents needed to verify your profile. Our team reviews every upload." />
      <Card>
        <CardHeader>
          <CardTitle>
            Verification status <StatusBadge status={borrower.kycStatus} tones={kycTones} />
          </CardTitle>
        </CardHeader>
        <CardContent>
          <DescriptionList
            columns={2}
            items={required.map((t) => {
              const d = latest(t);
              return { label: fmt.lookup("documentTypes", t), value: d ? `${d.fileName} · ${d.status.toLowerCase()}` : "Not uploaded" };
            })}
          />
          {stored.length > 0 && (
            <ul className="mt-4 flex flex-col gap-1">
              {stored.map((d) => (
                <li key={d.id} className="flex items-center justify-between gap-2 text-sm">
                  <span>
                    {fmt.lookup("documentTypes", d.typeCode)} — {d.fileName}
                  </span>
                  <DocumentFileLink target={{ kind: "portal" }} ownerId={borrower.id} doc={d} />
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
      {can("portal.documents.upload") && (
        <Card>
          <CardHeader>
            <CardTitle>Upload a document</CardTitle>
          </CardHeader>
          <CardContent>
            <Grid columns={{ base: 1, md: 3 }} gap="medium">
              <Field label="Document type" required>
                <Select value={typeCode} onChange={(e) => setTypeCode(e.target.value)} placeholder="Select type" options={fmt.options("documentTypes")} />
              </Field>
              <Field label="File" required>
                <Input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              </Field>
              <div className="flex items-end">
                <Button iconBefore={<Upload className="size-4" />} disabled={!file || !typeCode} onClick={() => void upload()}>
                  Upload
                </Button>
              </div>
            </Grid>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

// -- Loan detail -----------------------------------------------------------------------------------

export function PortalLoan({ id }: { id: string }) {
  const db = useDb();
  const fmt = useFormat();
  const run = useRun();
  const { can } = useCurrentUser();
  const { loans } = useOwnRecord();
  const [paying, setPaying] = useState(false);
  const loan = loans.find((l) => l.id === id);
  if (!loan) return <EmptyState title="Loan not found" action={<Link href="/portal">Back to my loans</Link>} />;
  const pos = isServicing(loan) ? positionOf(db, loan) : undefined;
  const instructions = loan.paymentInstructions ?? [];
  const instructionColumns: DataTableColumn<PaymentInstruction>[] = [
    { id: "date", header: "Date", accessor: "date", cell: (p) => fmt.date(p.date) },
    { id: "reference", header: "Reference", accessor: "reference" },
    { id: "method", header: "Method", accessor: (p) => fmt.lookup("paymentMethods", p.method) },
    { id: "amount", header: "Amount", numeric: true, accessor: "amount", cell: (p) => fmt.money(p.amount) },
    {
      id: "status",
      header: "Status",
      accessor: "status",
      cell: (p) => (
        <div>
          <StatusBadge status={p.status} tones={instructionTones} />
          {p.rejectionReason && <span className="mt-1 block text-xs text-fg-subtle">{p.rejectionReason}</span>}
        </div>
      ),
    },
  ];
  const draft = loan.status === "DRAFT" || loan.status === "RETURNED";
  const tabs = [
    { id: "schedule", label: loan.disbursement ? "Schedule" : "Schedule preview", content: <ScheduleTab loan={loan} /> },
    ...(loan.disbursement
      ? [
          { id: "payments", label: "Payments", badge: loan.repayments.length || undefined, content: <RepaymentsTab loan={loan} /> },
          { id: "statement", label: "Statement", content: <StatementTab loan={loan} /> },
        ]
      : []),
    ...(instructions.length
      ? [{ id: "initiated", label: "Payments I made", badge: instructions.filter((p) => p.status === "PENDING").length || undefined, content: <DataTable label="Payments I made" columns={instructionColumns} data={instructions} getRowId={(p) => p.id} /> }]
      : []),
  ];
  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<HandCoins className="size-6" />}
        eyebrow="My loans"
        title={`${loan.ref} · ${loan.productName}`}
        description={<StatusBadge status={loan.status} tones={loanStatusTones} label={loanStatusLabels[loan.status]} />}
        actions={
          <div className="flex flex-wrap gap-2">
            {draft && can("portal.applications.create") && (
              <Button iconBefore={<Send className="size-4" />} onClick={() => void run("portalSubmitApplication", [loan.id])}>
                Submit application
              </Button>
            )}
            {pos && can("portal.repayments.initiate") && (
              <Button iconBefore={<HandCoins className="size-4" />} onClick={() => setPaying(true)}>
                Make a payment
              </Button>
            )}
          </div>
        }
      />
      {loan.status === "RETURNED" && loan.decision?.reason && <Alert tone="warning" title="Returned for changes">{loan.decision.reason}</Alert>}
      <Grid columns={{ base: 1, sm: 2, lg: 4 }} gap="medium">
        <StatCard label="Amount" value={fmt.money(loan.approvedAmount ?? loan.requestedAmount)} />
        <StatCard label="Tenure" value={`${loan.tenure} installments`} />
        <StatCard label="Outstanding" value={pos ? fmt.money(pos.loanBalance) : "—"} tone="accent" />
        <StatCard label="Overdue" value={pos ? fmt.money(pos.overdueAmount) : "—"} tone={pos && pos.overdueAmount > 0 ? "danger" : "success"} />
      </Grid>
      {instructions.some((p) => p.status === "PENDING") && <Badge tone="info">Payment awaiting confirmation</Badge>}
      <Tabs items={tabs} defaultValue="schedule" label="Loan sections" />
      {paying && pos && <PayModal loan={loan} suggested={pos.overdueAmount} onClose={() => setPaying(false)} />}
    </div>
  );
}

function PayModal({ loan, suggested, onClose }: { loan: Loan; suggested: number; onClose: () => void }) {
  const fmt = useFormat();
  const run = useRun();
  const methods = fmt.options("paymentMethods");
  const [amount, setAmount] = useState(suggested > 0 ? String(fmt.major(suggested)) : "");
  const [method, setMethod] = useState(methods[0]?.value ?? "");
  const [reference, setReference] = useState("");
  const submit = async () => {
    const r = await run("initiateRepayment", [loan.id, { amount: fmt.toMinor(Number(amount) || 0), method, reference }]);
    if (r) onClose();
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Make a payment"
      description="Tell us about a payment you have made. It is applied to your loan once our team confirms the funds."
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton onClick={submit}>Send payment details</SubmitButton>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Amount" required>
          <Input inputMode="decimal" prefix={fmt.currencySymbol} value={amount} onChange={(e) => setAmount(e.target.value)} numeric />
        </Field>
        <Field label="Payment method" required>
          <Select value={method} onChange={(e) => setMethod(e.target.value)} options={methods} />
        </Field>
        <Field label="Payment reference" required description="The reference shown on your bank transfer or receipt.">
          <Input value={reference} onChange={(e) => setReference(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

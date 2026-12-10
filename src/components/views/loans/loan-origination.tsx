"use client";

import { useState } from "react";
import { CheckCircle2, RefreshCcw, Upload, XCircle } from "lucide-react";
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ChecklistPanel,
  ConfirmDialog,
  EmptyState,
  Field,
  FileUpload,
  Grid,
  Input,
  Modal,
  Select,
  StatusBadge,
  SubmitButton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  type ChecklistItem,
} from "@credigit/web-ui";

import type { ApprovalCondition, BorrowerDocument, BureauReport, Loan } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, useRun, useRunStrict, useUploadDocument } from "@/lib/store/hooks";
import { DocumentFileLink } from "@/components/document-file-link";

const docTones = { PENDING: "warning", VERIFIED: "success", REJECTED: "danger", EXPIRED: "neutral" } as const;
const parseMajor = (s: string) => Number(s.replace(/,/g, "")) || 0;

/** Edits a draft or returned application (PRD 3.5 "Returned for Modification"); submit it again afterwards. */
export function EditApplicationDialog({ loan, open, onOpenChange }: { loan: Loan; open: boolean; onOpenChange: (open: boolean) => void }) {
  const db = useDb();
  const fmt = useFormat();
  const strict = useRunStrict();
  const borrower = db.borrowers.find((b) => b.id === loan.borrowerId);
  const products = db.products.filter((p) => p.status === "ACTIVE" && p.borrowerType === borrower?.type);
  const [productId, setProductId] = useState(loan.productId);
  const [amount, setAmount] = useState(String(fmt.major(loan.requestedAmount)));
  const [tenure, setTenure] = useState(String(loan.tenure));
  const [purpose, setPurpose] = useState(loan.purpose);
  const [rate, setRate] = useState(String(loan.terms.annualRate));
  const [error, setError] = useState<string | null>(null);
  const product = db.products.find((p) => p.id === productId);
  const negotiable = product && (product.annualRateMin != null || product.annualRateMax != null);
  const unit = product?.tenureUnit ? fmt.lookup("tenorUnits", product.tenureUnit).toLowerCase() : "installments";

  const save = async () => {
    try {
      await strict("updateApplication", [
        loan.id,
        {
          productId,
          amount: fmt.toMinor(parseMajor(amount)),
          tenure: Number(tenure) || 0,
          purpose,
          annualRate: negotiable ? Number(rate) : productId === loan.productId ? loan.terms.annualRate : undefined,
        },
      ]);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="large"
      title={`Edit ${loan.ref}`}
      description={loan.status === "RETURNED" ? "Make the requested corrections, then submit the application again." : "Update the draft application."}
      footer={
        <>
          <Button variant="tertiary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <SubmitButton onClick={save}>Save changes</SubmitButton>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error && (
          <Alert tone="danger" title="Not saved">
            {error}
          </Alert>
        )}
        {loan.status === "RETURNED" && loan.decision?.reason && (
          <Alert tone="warning" title={`Returned by ${loan.decision.by}`}>
            {loan.decision.reason}
          </Alert>
        )}
        <Grid columns={{ base: 1, md: 2 }} gap="medium">
          <Field label="Loan product" required>
            <Select value={productId} onChange={(e) => setProductId(e.target.value)} options={products.map((p) => ({ value: p.id, label: `${p.name} (${p.code})` }))} />
          </Field>
          <Field label="Purpose" required>
            <Select value={purpose} onChange={(e) => setPurpose(e.target.value)} options={fmt.options("loanPurposes")} />
          </Field>
          <Field label="Requested principal" required description={product ? `${fmt.money(product.principalMin)} – ${fmt.money(product.principalMax)}` : undefined}>
            <Input prefix={fmt.currencySymbol} inputMode="decimal" numeric value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label={`Tenure (${unit})`} required description={product ? `${product.tenureMin} – ${product.tenureMax}` : undefined}>
            <Input type="number" value={tenure} onChange={(e) => setTenure(e.target.value)} />
          </Field>
          {negotiable && (
            <Field label="Annual rate (%)" required description={`${product?.annualRateMin ?? "—"}% – ${product?.annualRateMax ?? "—"}%`}>
              <Input inputMode="decimal" numeric value={rate} onChange={(e) => setRate(e.target.value)} />
            </Field>
          )}
        </Grid>
      </div>
    </Modal>
  );
}

/** Loan-specific documents (PRD 4.2.4): attach, then a different user verifies or rejects them. */
export function LoanDocumentsTab({ loan }: { loan: Loan }) {
  const db = useDb();
  const fmt = useFormat();
  const run = useRun();
  const strict = useRunStrict();
  const uploadDocument = useUploadDocument();
  const { can, user } = useCurrentUser();
  const product = db.products.find((p) => p.id === loan.productId);
  const required = product?.eligibility.requiredLoanDocuments ?? [];
  const [docType, setDocType] = useState(required.find((t) => !loan.documents.some((d) => d.typeCode === t)) ?? required[0] ?? "");
  const [files, setFiles] = useState<File[]>([]);
  const [rejecting, setRejecting] = useState<BorrowerDocument | null>(null);
  const editable = !loan.disbursement && !["REJECTED", "CANCELLED"].includes(loan.status);

  const upload = async () => {
    if (!docType || files.length === 0) return;
    const batch = files;
    setFiles([]);
    for (const f of batch) {
      const ok = await uploadDocument({ kind: "loan", loanId: loan.id }, f, { typeCode: docType }, { silent: f !== batch[batch.length - 1] });
      if (!ok) break;
    }
  };

  const latest = (type: string) => [...loan.documents].reverse().find((d) => d.typeCode === type);
  const checklist: ChecklistItem[] = required.map((t) => {
    const d = latest(t);
    return {
      id: t,
      title: fmt.lookup("documentTypes", t),
      description: d ? `${d.fileName} · ${d.status.toLowerCase()}${d.verifiedBy ? ` by ${d.verifiedBy}` : ""}` : "Not attached",
      status: d?.status === "VERIFIED" ? "met" : d?.status === "REJECTED" || d?.status === "EXPIRED" ? "breached" : "pending",
      locked: true,
    };
  });

  return (
    <Grid columns={{ base: 1, lg: 3 }} gap="medium">
      <div className="flex flex-col gap-4 lg:col-span-2">
        <Card>
          <CardHeader>
            <CardTitle>Application documents</CardTitle>
          </CardHeader>
          <CardContent>
            {loan.documents.length === 0 ? (
              <EmptyState title="No documents attached" description="Attach loan-specific documents such as the signed offer or guarantor forms." />
            ) : (
              <Table>
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>Document</TableHeaderCell>
                    <TableHeaderCell>Attached</TableHeaderCell>
                    <TableHeaderCell>Status</TableHeaderCell>
                    <TableHeaderCell>Actions</TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {[...loan.documents].reverse().map((d) => (
                    <TableRow key={d.id}>
                      <TableCell>
                        <div className="font-semibold text-fg">{fmt.lookup("documentTypes", d.typeCode)}</div>
                        <div className="text-sm text-fg-muted">
                          {d.fileName} · {Math.round(d.size / 1024)} KB
                        </div>
                        <DocumentFileLink target={{ kind: "loan", loanId: loan.id }} ownerId={loan.id} doc={d} />
                      </TableCell>
                      <TableCell>
                        <div className="text-sm">{fmt.dateTime(d.uploadedAt)}</div>
                        <div className="text-sm text-fg-muted">{d.uploadedBy}</div>
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={d.status} tones={docTones} />
                        {d.note && <div className="mt-1 text-sm text-fg-muted">{d.note}</div>}
                      </TableCell>
                      <TableCell>
                        {can("applications.review") && d.status === "PENDING" && d.uploadedById === user?.id ? (
                          <span className="text-sm text-fg-subtle">Attached by you — another user must verify</span>
                        ) : can("applications.review") && d.status === "PENDING" ? (
                          <div className="flex flex-wrap gap-2">
                            <Button size="small" variant="secondary" iconBefore={<CheckCircle2 className="size-4" />} onClick={() => void run("setLoanDocumentStatus", [loan.id, d.id, "VERIFIED"])}>
                              Verify
                            </Button>
                            <Button size="small" variant="tertiary" iconBefore={<XCircle className="size-4" />} onClick={() => setRejecting(d)}>
                              Reject
                            </Button>
                          </div>
                        ) : (
                          <span className="text-sm text-fg-subtle">{d.verifiedBy ? `${d.verifiedBy}, ${fmt.date(d.verifiedAt)}` : "—"}</span>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
        {editable && can("applications.create") && (
          <Card>
            <CardHeader>
              <CardTitle>Attach document</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <Field label="Document type" required>
                <Select value={docType} onChange={(e) => setDocType(e.target.value)} placeholder="Select a type" options={fmt.options("documentTypes")} />
              </Field>
              <FileUpload accept=".pdf,image/*" maxSizeMb={10} multiple files={files} onFilesChange={setFiles} title="Drop files here or browse" />
              <div className="flex justify-end">
                <Button iconBefore={<Upload className="size-4" />} disabled={files.length === 0 || !docType} onClick={upload}>
                  Attach
                </Button>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
      {required.length > 0 && <ChecklistPanel title="Required by the product" description={`${product?.name}: verified documents needed for eligibility.`} items={checklist} />}
      <ConfirmDialog
        open={!!rejecting}
        onOpenChange={(o) => !o && setRejecting(null)}
        tone="danger"
        title="Reject document?"
        description={rejecting ? `${fmt.lookup("documentTypes", rejecting.typeCode)} — ${rejecting.fileName}` : undefined}
        reason="required"
        minReasonLength={db.config.settings.minReasonLength}
        confirmLabel="Reject"
        onConfirm={async (reason) => {
          if (rejecting) await strict("setLoanDocumentStatus", [loan.id, rejecting.id, "REJECTED", reason]);
          setRejecting(null);
        }}
      />
    </Grid>
  );
}

/** Approval conditions to satisfy before disbursement (PRD 4.3.1 / 5.1.1). */
export function ApprovalConditionsPanel({ loan }: { loan: Loan }) {
  const run = useRun();
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const conditions: ApprovalCondition[] = loan.conditions ?? [];
  if (!conditions.length) return null;
  const items: ChecklistItem[] = conditions.map((c) => ({
    id: c.id,
    title: c.text,
    description: c.satisfied ? `Satisfied by ${c.satisfiedBy}, ${fmt.dateTime(c.satisfiedAt)}${c.note ? ` — ${c.note}` : ""}` : "Outstanding",
    status: c.satisfied ? "met" : "pending",
    locked: true,
  }));
  return (
    <div className="flex flex-col gap-2">
      <ChecklistPanel title="Approval conditions" description={`Set by ${loan.decision?.by ?? "the approver"}; each must be satisfied before disbursement.`} items={items} />
      {loan.status === "APPROVED" && can("disbursements.execute") && (
        <div className="flex flex-wrap gap-2">
          {conditions
            .filter((c) => !c.satisfied)
            .map((c) => (
              <Button key={c.id} size="small" variant="secondary" iconBefore={<CheckCircle2 className="size-4" />} onClick={() => void run("satisfyApprovalCondition", [loan.id, c.id])}>
                Mark satisfied: {c.text.length > 40 ? `${c.text.slice(0, 40)}…` : c.text}
              </Button>
            ))}
        </div>
      )}
    </div>
  );
}

/** Latest Unavailable / Pending Retry bureau inquiry for this application, if it has not been retried. */
export function pendingBureauRetry(reports: BureauReport[], loan: Loan): BureauReport | undefined {
  const latest = reports.filter((r) => r.loanId === loan.id).sort((a, b) => b.inquiredAt.localeCompare(a.inquiredAt))[0];
  return latest && latest.status !== "SUCCESS" && !latest.retriedBy ? latest : undefined;
}

/** Alert with a Retry action for an Unavailable / Pending Retry bureau inquiry (PRD 4.2.1). */
export function BureauRetryAlert({ loan }: { loan: Loan }) {
  const db = useDb();
  const fmt = useFormat();
  const run = useRun();
  const { can } = useCurrentUser();
  const report = pendingBureauRetry(db.bureauReports, loan);
  if (!report || !["SUBMITTED", "UNDER_REVIEW"].includes(loan.status)) return null;
  return (
    <Alert
      tone="warning"
      title="Credit bureau check: Unavailable / Pending Retry"
      action={
        can("bureau.check") ? (
          <Button size="small" variant="secondary" iconBefore={<RefreshCcw className="size-4" />} onClick={() => void run("retryBureauCheck", [report.id])}>
            Retry bureau check
          </Button>
        ) : undefined
      }
    >
      {report.bureauName} did not return a report on {fmt.dateTime(report.inquiredAt)}
      {report.summary?.reason ? ` (${report.summary.reason})` : ""}. The bureau rule is flagged for manual verification until a retry succeeds.
    </Alert>
  );
}

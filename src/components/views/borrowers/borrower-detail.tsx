"use client";

import Link from "next/link";
import { useState } from "react";
import { CheckCircle2, FilePlus2, FileSearch, KeyRound, Pencil, ShieldAlert, Upload, User, XCircle } from "lucide-react";
import {
  AuditTrail,
  Avatar,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ChecklistPanel,
  ConfirmDialog,
  DescriptionList,
  EmptyState,
  EntityHeader,
  Field,
  FileUpload,
  Gauge,
  Grid,
  Input,
  KeyValueGrid,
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
  Tabs,
  Textarea,
  type ChecklistItem,
} from "@credigit/web-ui";

import { borrowerExposure, isServicing, positionOf, requiredDocuments } from "@/lib/domain/commands";
import type { Borrower, BorrowerDocument } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, useRun, useRunStrict, useUploadDocument } from "@/lib/store/hooks";
import { DocumentFileLink } from "@/components/document-file-link";
import { WhatsAppLink } from "@/components/whatsapp-link";
import { bureauTones, kycTones, loanStatusLabels, loanStatusTones } from "@/lib/ui/status";

import { UserDialog } from "../admin/users";
import { BorrowerFields, borrowerFormFrom, toBorrowerInput, type BorrowerFormState } from "./borrower-form";

export function BorrowerDetailView({ id }: { id: string }) {
  const db = useDb();
  const fmt = useFormat();
  const run = useRun();
  const { can } = useCurrentUser();
  const borrower = db.borrowers.find((b) => b.id === id);
  const [editing, setEditing] = useState(false);
  const [overriding, setOverriding] = useState(false);
  const [grantingPortal, setGrantingPortal] = useState(false);

  if (!borrower) {
    return (
      <EmptyState
        title="Borrower not found"
        description="The record may have been removed or the link is incorrect."
        action={
          <Button as={Link} href="/borrowers">
            Back to borrowers
          </Button>
        }
      />
    );
  }

  const portalUser = db.users.find((u) => u.borrowerId === borrower.id);
  // The self-service role is whichever active role grants portal access (no role ID is assumed).
  const portalRole = db.roles.find((r) => r.status === "ACTIVE" && r.permissions.includes("portal.access"));
  const ageApplies = String(db.config.lookups.borrowerTypes.find((t) => t.code === borrower.type)?.meta?.ageApplies ?? "false") === "true";
  // WhatsApp opens with a message for the situation: outstanding KYC documents, otherwise a general greeting.
  const missingDocs = requiredDocuments(db.config, borrower.type).filter((t) => [...borrower.documents].reverse().find((d) => d.typeCode === t)?.status !== "VERIFIED");
  const whatsapp = (
    <WhatsAppLink
      number={borrower.whatsappNumber}
      context={missingDocs.length ? "kyc.documentsMissing" : "borrower.general"}
      values={{ borrowerName: borrower.name, documents: missingDocs.map((t) => fmt.lookup("documentTypes", t)).join(", ") }}
    />
  );

  return (
    <div className="flex flex-col gap-6">
      <EntityHeader
        eyebrow={`${fmt.lookup("borrowerTypes", borrower.type)} borrower`}
        title={borrower.name}
        identifier={borrower.ref}
        identifierLabel="Borrower reference"
        status={{ status: borrower.kycStatus, tones: kycTones, label: `KYC ${borrower.kycStatus.toLowerCase()}` }}
        media={<Avatar name={borrower.name} size="large" />}
        back={{ href: "/borrowers", label: "Borrowers" }}
        linkComponent={Link}
        facts={[
          { label: "Primary ID", value: borrower.primaryId, mono: true },
          { label: "Phone", value: borrower.phone },
          ...(borrower.whatsappNumber ? [{ label: "WhatsApp", value: whatsapp }] : []),
          { label: ageApplies ? "Monthly income" : "Monthly revenue", value: fmt.money(borrower.monthlyIncome), mono: true },
          { label: "Risk tier", value: borrower.riskTier ? fmt.lookup("riskTiers", borrower.riskTier) : "Not rated" },
        ]}
        actions={
          <>
            {can("borrowers.edit") && (
              <Button variant="tertiary" iconBefore={<Pencil className="size-4" />} onClick={() => setEditing(true)}>
                Edit profile
              </Button>
            )}
            {can("borrowers.riskTier.override") && (
              <Button variant="tertiary" iconBefore={<ShieldAlert className="size-4" />} onClick={() => setOverriding(true)}>
                Override risk tier
              </Button>
            )}
            {can("users.manage") && !portalUser && portalRole && (
              <Button variant="tertiary" iconBefore={<KeyRound className="size-4" />} onClick={() => setGrantingPortal(true)}>
                Give portal access
              </Button>
            )}
            {can("bureau.check") && (
              <Button
                variant="tertiary"
                iconBefore={<FileSearch className="size-4" />}
                onClick={() => void run("bureauCheck", [borrower.id, {}])}
              >
                Run credit bureau check
              </Button>
            )}
            {can("applications.create") && (
              <Button as={Link} href={`/applications/new?borrower=${borrower.id}`} iconBefore={<FilePlus2 className="size-4" />}>
                New application
              </Button>
            )}
          </>
        }
      />
      {grantingPortal && portalRole && (
        <UserDialog initial={{ name: borrower.name, email: borrower.email, phone: borrower.phone, roleId: portalRole.id, borrowerId: borrower.id }} onClose={() => setGrantingPortal(false)} />
      )}
      <Tabs
        label="Borrower sections"
        items={[
          { id: "profile", label: "Profile", content: <ProfileTab borrower={borrower} ageApplies={ageApplies} /> },
          { id: "kyc", label: "KYC documents", badge: borrower.documents.filter((d) => d.status === "PENDING").length || undefined, content: <KycTab borrower={borrower} /> },
          { id: "exposure", label: "Exposure & risk", content: <ExposureTab borrower={borrower} /> },
          { id: "loans", label: "Loans", badge: db.loans.filter((l) => l.borrowerId === borrower.id).length || undefined, content: <LoansTab borrower={borrower} /> },
          { id: "bureau", label: "Credit bureau", content: <BureauTab borrower={borrower} /> },
          {
            id: "audit",
            label: "Audit",
            content: (
              <AuditTrail
                items={db.audit
                  .filter((a) => a.entityId === borrower.id)
                  .map((a) => ({ id: a.id, actor: { name: a.actorName, role: a.actorRole }, action: a.summary, type: a.action, timestamp: a.at, changes: a.changes, note: a.reason, tone: a.outcome === "BLOCKED" ? "danger" : undefined }))}
                formatTimestamp={(t) => fmt.dateTime(String(t))}
              />
            ),
          },
        ]}
      />
      {editing && <EditBorrowerDialog borrower={borrower} onClose={() => setEditing(false)} />}
      {overriding && <RiskTierDialog borrower={borrower} onClose={() => setOverriding(false)} />}
    </div>
  );
}

function ProfileTab({ borrower, ageApplies }: { borrower: Borrower; ageApplies: boolean }) {
  const fmt = useFormat();
  return (
    <Card>
      <CardContent>
        <DescriptionList
          columns={3}
          items={[
            { label: ageApplies ? "Full name" : "Legal entity name", value: borrower.name },
            { label: "Borrower type", value: fmt.lookup("borrowerTypes", borrower.type) },
            { label: ageApplies ? "Primary national ID" : "Registration number", value: borrower.primaryId, mono: true, copyValue: borrower.primaryId },
            ...(ageApplies ? [{ label: "Date of birth", value: fmt.date(borrower.dateOfBirth) }] : []),
            { label: "Phone", value: borrower.phone },
            { label: "WhatsApp", value: <WhatsAppLink number={borrower.whatsappNumber} context="borrower.general" values={{ borrowerName: borrower.name }} /> },
            { label: "Email", value: borrower.email },
            { label: "Address", value: borrower.address, span: 2 as const },
            { label: ageApplies ? "Employer" : "Industry / sector", value: borrower.employer },
            { label: ageApplies ? "Monthly income" : "Monthly revenue", value: fmt.money(borrower.monthlyIncome), mono: true },
            { label: "Existing monthly obligations", value: fmt.money(borrower.monthlyObligations), mono: true },
            { label: "KYC status", status: borrower.kycStatus, statusTones: kycTones },
            { label: "Risk tier", value: borrower.riskTier ? fmt.lookup("riskTiers", borrower.riskTier) : "Not rated", hint: borrower.riskTierBasis },
            { label: "Registered", value: `${fmt.dateTime(borrower.createdAt)} by ${borrower.createdBy}` },
          ]}
        />
      </CardContent>
    </Card>
  );
}

function KycTab({ borrower }: { borrower: Borrower }) {
  const db = useDb();
  const fmt = useFormat();
  const run = useRun();
  const strict = useRunStrict();
  const uploadDocument = useUploadDocument();
  const { can, user } = useCurrentUser();
  const required = requiredDocuments(db.config, borrower.type);
  const [expiresOn, setExpiresOn] = useState("");
  const [docType, setDocType] = useState(required.find((t) => !borrower.documents.some((d) => d.typeCode === t)) ?? required[0] ?? "");
  const [files, setFiles] = useState<File[]>([]);
  const [rejecting, setRejecting] = useState<BorrowerDocument | null>(null);
  const uploaderCannotVerify = db.config.rules.some((r) => r.key === "kyc.sod.uploaderCannotVerify" && r.value === true);

  const latest = (type: string) => [...borrower.documents].reverse().find((d) => d.typeCode === type);
  const checklist: ChecklistItem[] = required.map((t) => {
    const d = latest(t);
    return {
      id: t,
      title: fmt.lookup("documentTypes", t),
      description: d ? `${d.fileName} · ${d.status.toLowerCase()}${d.verifiedBy ? ` by ${d.verifiedBy}` : ""}` : "Not uploaded",
      status: d?.status === "VERIFIED" ? "met" : d?.status === "REJECTED" || d?.status === "EXPIRED" ? "breached" : "pending",
      locked: true,
    };
  });

  const upload = async () => {
    if (!docType || files.length === 0) return;
    const batch = files;
    setFiles([]);
    let uploaded = 0;
    for (const f of batch) {
      const isLast = f === batch[batch.length - 1];
      const ok = await uploadDocument({ kind: "borrower", borrowerId: borrower.id }, f, { typeCode: docType, expiresOn: expiresOn || undefined }, { silent: !isLast, success: `${uploaded + 1} document(s) uploaded.` });
      if (!ok) break;
      uploaded += 1;
    }
  };

  return (
    <Grid columns={{ base: 1, lg: 3 }} gap="medium">
      <div className="flex flex-col gap-4 lg:col-span-2">
        <Card>
          <CardHeader>
            <CardTitle>Uploaded documents</CardTitle>
          </CardHeader>
          <CardContent>
            {borrower.documents.length === 0 ? (
              <EmptyState title="No documents yet" description="Upload the configured KYC documents to start verification." />
            ) : (
              <Table>
                <TableHead>
                  <TableRow>
                    <TableHeaderCell>Document</TableHeaderCell>
                    <TableHeaderCell>Uploaded</TableHeaderCell>
                    <TableHeaderCell>Status</TableHeaderCell>
                    <TableHeaderCell>Actions</TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {[...borrower.documents].reverse().map((d) => (
                    <TableRow key={d.id}>
                      <TableCell>
                        <div className="font-semibold text-fg">{fmt.lookup("documentTypes", d.typeCode)}</div>
                        <div className="text-sm text-fg-muted">
                          {d.fileName} · {Math.round(d.size / 1024)} KB{d.expiresOn ? ` · valid until ${fmt.date(d.expiresOn)}` : ""}
                        </div>
                        <DocumentFileLink target={{ kind: "borrower", borrowerId: borrower.id }} ownerId={borrower.id} doc={d} />
                      </TableCell>
                      <TableCell>
                        <div className="text-sm">{fmt.dateTime(d.uploadedAt)}</div>
                        <div className="text-sm text-fg-muted">{d.uploadedBy}</div>
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={d.status} tones={kycTones} />
                        {d.note && <div className="mt-1 text-sm text-fg-muted">{d.note}</div>}
                      </TableCell>
                      <TableCell>
                        {can("borrowers.kyc.verify") && d.status === "PENDING" && d.uploadedById === user?.id && uploaderCannotVerify ? (
                          <span className="text-sm text-fg-subtle">Uploaded by you — another user must verify</span>
                        ) : can("borrowers.kyc.verify") && d.status === "PENDING" ? (
                          <div className="flex flex-wrap gap-2">
                            <Button size="small" variant="secondary" iconBefore={<CheckCircle2 className="size-4" />} onClick={() => void run("setDocumentStatus", [borrower.id, d.id, "VERIFIED"])}>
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
        {can("borrowers.documents.upload") && (
          <Card>
            <CardHeader>
              <CardTitle>Upload document</CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <Field label="Document type" required>
                <Select value={docType} onChange={(e) => setDocType(e.target.value)} options={fmt.options("documentTypes")} />
              </Field>
              <Field label="Valid until" optional description="The document becomes Expired once the business date passes this date.">
                <Input type="date" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} min={fmt.businessDate} />
              </Field>
              <FileUpload accept=".pdf,image/*" maxSizeMb={10} multiple files={files} onFilesChange={setFiles} title="Drop files here or browse" />
              <div className="flex justify-end">
                <Button iconBefore={<Upload className="size-4" />} disabled={files.length === 0 || !docType} onClick={upload}>
                  Upload
                </Button>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
      <ChecklistPanel
        title="KYC requirements"
        description={`Configured for ${fmt.lookup("borrowerTypes", borrower.type)} borrowers. Overall KYC: ${borrower.kycStatus.toLowerCase()}.`}
        items={checklist}
      />
      <ConfirmDialog
        open={!!rejecting}
        onOpenChange={(o) => !o && setRejecting(null)}
        title="Reject document"
        description={rejecting ? `${fmt.lookup("documentTypes", rejecting.typeCode)} — ${rejecting.fileName}` : undefined}
        tone="danger"
        reason="required"
        minReasonLength={db.config.settings.minReasonLength}
        reasonDescription="Shown to the loan officer and kept in the audit trail."
        confirmLabel="Reject document"
        onConfirm={async (reason) => {
          if (!rejecting) return;
          await strict("setDocumentStatus", [borrower.id, rejecting.id, "REJECTED", reason]);
          setRejecting(null);
        }}
      />
    </Grid>
  );
}

function ExposureTab({ borrower }: { borrower: Borrower }) {
  const db = useDb();
  const fmt = useFormat();
  const e = borrowerExposure(db, borrower.id);
  const profile = db.config.bureauProfiles.find((p) => p.active);
  const bands = [...(profile?.scoreBands ?? [])].sort((a, b) => a.min - b.min);
  const band = e.latestBureau?.score !== undefined ? bands.find((b) => e.latestBureau!.score! >= b.min && e.latestBureau!.score! <= b.max) : undefined;
  return (
    <Grid columns={{ base: 1, lg: 3 }} gap="medium">
      <div className="lg:col-span-2">
        <KeyValueGrid
          columns={3}
          items={[
            { label: "Total active principal", value: fmt.money(e.activePrincipal), mono: true },
            { label: "Total overdue", value: fmt.money(e.overdue), mono: true },
            { label: "Active loans", value: String(e.activeCount), mono: true },
            { label: "Past loans", value: String(e.pastCount), mono: true, hint: "Closed or written off" },
            { label: "Risk tier", value: borrower.riskTier ? fmt.lookup("riskTiers", borrower.riskTier) : "Not rated", hint: borrower.riskTierBasis },
            { label: "Latest bureau status", value: e.latestBureau ? e.latestBureau.status : "No report", hint: e.latestBureau ? fmt.dateTime(e.latestBureau.inquiredAt) : undefined },
          ]}
        />
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Latest credit score</CardTitle>
        </CardHeader>
        <CardContent>
          {e.latestBureau?.status === "SUCCESS" && e.latestBureau.score !== undefined && bands.length ? (
            <div className="flex flex-col items-center gap-2">
              <Gauge value={e.latestBureau.score} min={bands[0].min} max={bands[bands.length - 1].max} bands={bands.map((b) => ({ to: b.max, tone: b.tone }))} label={`${e.latestBureau.bureauName} score`} />
              {band && <Badge tone={band.tone}>{band.label}</Badge>}
              <p className="text-sm text-fg-muted">
                {e.latestBureau.defaults} default(s) · {fmt.money(e.latestBureau.externalDebt)} external debt
              </p>
            </div>
          ) : (
            <EmptyState icon={<User className="size-6" />} title="No score on file" description="Run a credit bureau check to retrieve one." />
          )}
        </CardContent>
      </Card>
    </Grid>
  );
}

function LoansTab({ borrower }: { borrower: Borrower }) {
  const db = useDb();
  const fmt = useFormat();
  const loans = db.loans.filter((l) => l.borrowerId === borrower.id);
  if (!loans.length) return <EmptyState title="No loans or applications" description="This borrower has no applications yet." />;
  return (
    <Card>
      <CardContent>
        <Table>
          <TableHead>
            <TableRow>
              <TableHeaderCell>Loan</TableHeaderCell>
              <TableHeaderCell>Product</TableHeaderCell>
              <TableHeaderCell numeric>Amount</TableHeaderCell>
              <TableHeaderCell numeric>Outstanding</TableHeaderCell>
              <TableHeaderCell numeric>Overdue</TableHeaderCell>
              <TableHeaderCell>Status</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {loans.map((l) => {
              const pos = isServicing(l) ? positionOf(db, l) : undefined;
              return (
                <TableRow key={l.id}>
                  <TableCell>
                    <Link href={`/loans/${l.id}`} className="font-semibold text-link hover:underline">
                      {l.ref}
                    </Link>
                    <div className="text-sm text-fg-muted">{fmt.date(l.createdAt)}</div>
                  </TableCell>
                  <TableCell>{l.productName}</TableCell>
                  <TableCell numeric>{fmt.money(l.approvedAmount ?? l.requestedAmount)}</TableCell>
                  <TableCell numeric>{pos ? fmt.money(pos.principalOutstanding) : "—"}</TableCell>
                  <TableCell numeric>{pos ? fmt.money(pos.overdueAmount) : "—"}</TableCell>
                  <TableCell>
                    <StatusBadge status={l.status} tones={loanStatusTones} label={loanStatusLabels[l.status]} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function BureauTab({ borrower }: { borrower: Borrower }) {
  const db = useDb();
  const fmt = useFormat();
  const reports = db.bureauReports.filter((r) => r.borrowerId === borrower.id);
  if (!reports.length) return <EmptyState title="No credit bureau inquiries" description="Inquiries run automatically on submission or manually from this page." />;
  return (
    <Card>
      <CardContent>
        <Table>
          <TableHead>
            <TableRow>
              <TableHeaderCell>Inquired</TableHeaderCell>
              <TableHeaderCell>Trigger</TableHeaderCell>
              <TableHeaderCell>Bureau</TableHeaderCell>
              <TableHeaderCell>Reference</TableHeaderCell>
              <TableHeaderCell numeric>Score</TableHeaderCell>
              <TableHeaderCell numeric>Defaults</TableHeaderCell>
              <TableHeaderCell numeric>External debt</TableHeaderCell>
              <TableHeaderCell>Status</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {reports.map((r) => (
              <TableRow key={r.id}>
                <TableCell>
                  <div>{fmt.dateTime(r.inquiredAt)}</div>
                  <div className="text-sm text-fg-muted">{r.initiatedBy}</div>
                </TableCell>
                <TableCell>
                  <Badge tone={r.trigger === "MANUAL" ? "accent" : "neutral"}>{r.trigger === "MANUAL" ? "Manual" : "Automated"}</Badge>
                </TableCell>
                <TableCell>{r.bureauName}</TableCell>
                <TableCell>
                  <span className="font-mono text-sm">{r.bureauRef ?? "—"}</span>
                </TableCell>
                <TableCell numeric>{r.score ?? "—"}</TableCell>
                <TableCell numeric>{r.defaults ?? "—"}</TableCell>
                <TableCell numeric>{r.externalDebt !== undefined ? fmt.money(r.externalDebt) : "—"}</TableCell>
                <TableCell>
                  <StatusBadge status={r.status} tones={bureauTones} label={r.status === "UNAVAILABLE" ? "Unavailable / Pending Retry" : undefined} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}

function EditBorrowerDialog({ borrower, onClose }: { borrower: Borrower; onClose: () => void }) {
  const db = useDb();
  const fmt = useFormat();
  const strict = useRunStrict();
  const [type, setType] = useState(borrower.type);
  const [form, setForm] = useState<BorrowerFormState>(() => borrowerFormFrom(borrower, fmt));
  const [error, setError] = useState<string>();
  const duplicate = db.borrowers.some((b) => b.id !== borrower.id && b.primaryId.toLowerCase() === form.primaryId.trim().toLowerCase());
  const save = async () => {
    try {
      await strict("updateBorrower", [borrower.id, toBorrowerInput(db.config, type, form, fmt, borrower.accountOfficerId)]);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Edit borrower profile"
      description="Every changed field is recorded in the audit trail with its before and after value."
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton onClick={save} disabled={duplicate}>
            Save changes
          </SubmitButton>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Borrower type" required>
          <Select value={type} onChange={(e) => setType(e.target.value)} options={fmt.options("borrowerTypes")} />
        </Field>
        <BorrowerFields config={db.config} type={type} form={form} onChange={setForm} fmt={fmt} primaryIdError={duplicate ? "Duplicate identifier" : undefined} />
        {error && <p className="text-sm text-danger">{error}</p>}
      </div>
    </Modal>
  );
}

function RiskTierDialog({ borrower, onClose }: { borrower: Borrower; onClose: () => void }) {
  const db = useDb();
  const fmt = useFormat();
  const strict = useRunStrict();
  const [tier, setTier] = useState(borrower.riskTierOverride?.tier ?? "");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string>();
  const save = async () => {
    try {
      await strict("overrideRiskTier", [borrower.id, tier || null, reason]);
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Override risk tier"
      description={`Currently ${borrower.riskTier ? fmt.lookup("riskTiers", borrower.riskTier) : "not rated"}. ${borrower.riskTierBasis ?? ""}`}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton onClick={save}>Save override</SubmitButton>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label="Risk tier" description="Choose “Use computed tier” to remove a manual override.">
          <Select value={tier} onChange={(e) => setTier(e.target.value)} options={[{ value: "", label: "Use computed tier" }, ...fmt.options("riskTiers")]} />
        </Field>
        <Field label="Reason" required description={`At least ${db.config.settings.minReasonLength} characters; kept in the audit trail.`}>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} />
        </Field>
        {error && <p className="text-sm text-danger">{error}</p>}
      </div>
    </Modal>
  );
}

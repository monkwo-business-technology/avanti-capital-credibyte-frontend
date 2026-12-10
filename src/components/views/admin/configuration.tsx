"use client";

import Link from "next/link";
import { useState } from "react";
import { CalendarClock, Pencil, Plus, Save, Settings2, Trash2 } from "lucide-react";
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  Field,
  Grid,
  IconButton,
  Input,
  KeyValueEditor,
  Modal,
  ModuleHeader,
  PermissionGate,
  RoleMultiSelect,
  RuleValueInput,
  Select,
  Stack,
  StatusBadge,
  SubmitButton,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tabs,
  fromKeyValuePairs,
  toKeyValuePairs,
  type DataTableColumn,
  type KeyValuePair,
} from "@credigit/web-ui";

import type { AgingBucket, LookupCategory, LookupItem, RoundingMode, SystemSettings } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, useRun } from "@/lib/store/hooks";

const categoryLabels: Record<LookupCategory, string> = {
  borrowerTypes: "Borrower types",
  documentTypes: "Document types",
  collateralTypes: "Collateral types",
  paymentMethods: "Payment methods",
  disbursementChannels: "Disbursement channels",
  collectionChannels: "Collection activity channels",
  loanPurposes: "Loan purposes",
  repaymentFrequencies: "Repayment frequencies",
  interestMethods: "Interest methods",
  rejectionReasons: "Rejection reasons",
  returnReasons: "Return reasons",
  reversalReasons: "Reversal reasons",
  writeOffReasons: "Write-off reasons",
  cancellationReasons: "Cancellation reasons",
  waiverReasons: "Waiver reasons",
  riskTiers: "Risk tiers",
  tenorUnits: "Tenor units",
  investorTypes: "Investor types",
  investmentPayoutFrequencies: "Investment payout frequencies",
  liquidationReasons: "Investment liquidation reasons",
  expenseCategories: "Expense categories",
  incomeCategories: "Other income categories",
  fixedAssetCategories: "Fixed asset categories",
  placementInstitutions: "Placement institutions",
  ledgerAccounts: "Ledger accounts (meta role → posting role)",
  escalationLevels: "Collections escalation levels",
};

const roundingOptions: { value: RoundingMode; label: string }[] = [
  { value: "HALF_UP", label: "Half up" },
  { value: "HALF_EVEN", label: "Half even (banker's)" },
  { value: "DOWN", label: "Down (truncate)" },
  { value: "UP", label: "Up" },
];

const toneOptions = ["success", "info", "warning", "danger", "neutral"].map((t) => ({ value: t, label: t[0].toUpperCase() + t.slice(1) }));

export function ConfigurationView() {
  const { can } = useCurrentUser();
  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<Settings2 className="size-6" />}
        eyebrow="Administration"
        title="Configuration"
        description="Every parameter, lookup list, aging bucket and dual-control policy is configuration — changes apply at runtime and are audited."
      />
      <PermissionGate allowed={can("config.manage")}>
        <Tabs
          label="Configuration sections"
          items={[
            { id: "params", label: "Parameters", content: <ParametersTab /> },
            { id: "lookups", label: "Lookups", content: <LookupsTab /> },
            { id: "aging", label: "Aging buckets", content: <AgingTab /> },
            { id: "wf", label: "Approval workflows", content: <WorkflowsTab /> },
            { id: "kyc", label: "KYC requirements", content: <KycTab /> },
          ]}
        />
      </PermissionGate>
    </div>
  );
}

function ParametersTab() {
  const db = useDb();
  const run = useRun();
  const [s, setS] = useState<SystemSettings>(() => ({ ...db.config.settings }));
  const [date, setDate] = useState(db.config.settings.businessDate);
  const set = <K extends keyof SystemSettings>(k: K, v: SystemSettings[K]) => setS((x) => ({ ...x, [k]: v }));

  return (
    <Stack gap="large">
      <Card>
        <CardHeader layout="stack" actions={<Button iconBefore={<Save className="size-4" />} onClick={() => run("updateSettings", [{ ...s, businessDate: db.config.settings.businessDate }])}>Save parameters</Button>}>
          <CardTitle>System parameters</CardTitle>
          <CardDescription>Currency, precision, rounding and reference formats.</CardDescription>
        </CardHeader>
        <CardContent>
          <Grid columns={{ base: 1, md: 2, xl: 3 }} gap="medium">
            <Field label="Institution name" htmlFor="inst">
              <Input id="inst" value={s.institutionName} onChange={(e) => set("institutionName", e.target.value)} />
            </Field>
            <Field label="Currency code" htmlFor="ccy">
              <Input id="ccy" value={s.currencyCode} onChange={(e) => set("currencyCode", e.target.value.toUpperCase())} />
            </Field>
            <Field label="Currency symbol" htmlFor="sym">
              <Input id="sym" value={s.currencySymbol} onChange={(e) => set("currencySymbol", e.target.value)} />
            </Field>
            <Field label="Minor units (decimal places)">
              <RuleValueInput type="number" integer min={0} max={4} value={s.minorUnits} onChange={(v) => set("minorUnits", typeof v === "number" ? v : 0)} />
            </Field>
            <Field label="Rounding mode" htmlFor="round">
              <Select id="round" value={s.roundingMode} options={roundingOptions} onChange={(e) => set("roundingMode", e.target.value as RoundingMode)} />
            </Field>
            <Field label="Locale" htmlFor="loc">
              <Input id="loc" value={s.locale} onChange={(e) => set("locale", e.target.value)} />
            </Field>
            <Field label="Borrower reference prefix" htmlFor="bpre">
              <Input id="bpre" value={s.borrowerRefPrefix} onChange={(e) => set("borrowerRefPrefix", e.target.value)} />
            </Field>
            <Field label="Loan reference prefix" htmlFor="lpre">
              <Input id="lpre" value={s.loanRefPrefix} onChange={(e) => set("loanRefPrefix", e.target.value)} />
            </Field>
            <Field label="Minimum reason length" description="Characters required for rejections, reversals, write-offs …">
              <RuleValueInput type="number" integer min={1} unit="chars" value={s.minReasonLength} onChange={(v) => set("minReasonLength", typeof v === "number" ? v : 1)} />
            </Field>
          </Grid>
        </CardContent>
      </Card>

      <Card>
        <CardHeader layout="stack">
          <CardTitle>Business date</CardTitle>
          <CardDescription>The date used for postings and delinquency evaluation. Moving it re-runs end-of-day delinquency (DPD, penalties, statuses).</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Business date" htmlFor="bdate">
              <Input id="bdate" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Button variant="secondary" iconBefore={<CalendarClock className="size-4" />} disabled={!date || date === db.config.settings.businessDate} onClick={() => run("setBusinessDate", [date])}>
              Move business date
            </Button>
          </div>
        </CardContent>
      </Card>
    </Stack>
  );
}

const metaCategories: LookupCategory[] = ["repaymentFrequencies", "interestMethods", "borrowerTypes"];

function LookupsTab() {
  const db = useDb();
  const run = useRun();
  const [category, setCategory] = useState<LookupCategory>("documentTypes");
  const [editing, setEditing] = useState<{ item: LookupItem; isNew: boolean; meta: KeyValuePair[] } | null>(null);
  const items = db.config.lookups[category];

  const open = (item: LookupItem | null) =>
    setEditing({
      item: item ? { ...item } : { code: "", label: "", status: "ACTIVE" },
      isNew: !item,
      meta: toKeyValuePairs((item?.meta ?? {}) as Record<string, string | number>),
    });

  const columns: DataTableColumn<LookupItem>[] = [
    { id: "code", header: "Code", accessor: "code", sortable: true, cell: (l) => <span className="font-code text-sm">{l.code}</span> },
    { id: "label", header: "Label", accessor: "label", sortable: true },
    { id: "description", header: "Description", accessor: (l) => l.description ?? "" },
    { id: "meta", header: "Attributes", accessor: (l) => Object.entries(l.meta ?? {}).map(([k, v]) => `${k}=${v}`).join(", ") },
    { id: "status", header: "Status", accessor: "status", cell: (l) => <StatusBadge status={l.status} tones={{ ACTIVE: "success", INACTIVE: "neutral" }} /> },
    {
      id: "actions",
      header: "Actions",
      exportable: false,
      cell: (l) => (
        <div className="flex gap-1">
          <IconButton label={`Edit ${l.label}`} icon={<Pencil className="size-4" />} variant="text" size="small" onClick={() => open(l)} />
          <Button size="small" variant="text" onClick={() => run("upsertLookup", [category, { ...l, status: l.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" }])}>
            {l.status === "ACTIVE" ? "Deactivate" : "Activate"}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <Stack gap="medium">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <Field label="Lookup list" htmlFor="cat">
          <Select id="cat" value={category} onChange={(e) => setCategory(e.target.value as LookupCategory)} options={(Object.keys(categoryLabels) as LookupCategory[]).map((c) => ({ value: c, label: categoryLabels[c] }))} />
        </Field>
        <Button iconBefore={<Plus className="size-4" />} onClick={() => open(null)}>
          Add item
        </Button>
      </div>
      <DataTable label={categoryLabels[category]} columns={columns} data={items} getRowId={(l) => l.code} searchable exportFilename={`lookup-${category}.csv`} />

      <Modal
        open={!!editing}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing?.isNew ? `Add to ${categoryLabels[category]}` : `Edit ${editing?.item.label}`}
        footer={
          <>
            <Button variant="tertiary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <SubmitButton
              onClick={() => {
                if (!editing) return;
                const meta = editing.meta.length ? fromKeyValuePairs(editing.meta) : undefined;
                const numeric = meta ? Object.fromEntries(Object.entries(meta).map(([k, v]) => [k, v !== "" && !Number.isNaN(Number(v)) ? Number(v) : v])) : undefined;
                void run("upsertLookup", [category, { ...editing.item, code: editing.item.code.trim().toUpperCase(), meta: numeric }]).then((r) => r && setEditing(null));
              }}
            >
              Save
            </SubmitButton>
          </>
        }
      >
        {editing && (
          <Stack gap="medium">
            <Field label="Code" htmlFor="lk-code" required description={editing.isNew ? "Stable identifier stored on records" : "Codes cannot change once in use"}>
              <Input id="lk-code" value={editing.item.code} disabled={!editing.isNew} onChange={(e) => setEditing({ ...editing, item: { ...editing.item, code: e.target.value } })} />
            </Field>
            <Field label="Display label" htmlFor="lk-label" required>
              <Input id="lk-label" value={editing.item.label} onChange={(e) => setEditing({ ...editing, item: { ...editing.item, label: e.target.value } })} />
            </Field>
            <Field label="Description" htmlFor="lk-desc" optional>
              <Input id="lk-desc" value={editing.item.description ?? ""} onChange={(e) => setEditing({ ...editing, item: { ...editing.item, description: e.target.value } })} />
            </Field>
            <Field label="Effective from" htmlFor="lk-eff" optional>
              <Input id="lk-eff" type="date" value={editing.item.effectiveFrom ?? ""} onChange={(e) => setEditing({ ...editing, item: { ...editing.item, effectiveFrom: e.target.value || undefined } })} />
            </Field>
            <Switch label="Active" checked={editing.item.status === "ACTIVE"} onCheckedChange={(c) => setEditing({ ...editing, item: { ...editing.item, status: c ? "ACTIVE" : "INACTIVE" } })} />
            {(metaCategories.includes(category) || editing.meta.length > 0) && (
              <KeyValueEditor label="Attributes" keyLabel="Attribute" valueLabel="Value" value={editing.meta} onChange={(meta) => setEditing({ ...editing, meta })} />
            )}
          </Stack>
        )}
      </Modal>
    </Stack>
  );
}

function AgingTab() {
  const db = useDb();
  const run = useRun();
  const [rows, setRows] = useState<AgingBucket[]>(() => db.config.agingBuckets.map((b) => ({ ...b })));
  const update = (i: number, patch: Partial<AgingBucket>) => setRows((r) => r.map((b, idx) => (idx === i ? { ...b, ...patch } : b)));

  return (
    <Card>
      <CardHeader
        layout="stack"
        actions={
          <Button iconBefore={<Save className="size-4" />} onClick={() => run("saveAgingBuckets", [rows])}>
            Save buckets
          </Button>
        }
      >
        <CardTitle>Delinquency aging buckets</CardTitle>
        <CardDescription>Contiguous DPD ranges starting at 0; the last bucket is open-ended (leave max empty). Used for PAR reporting and collections.</CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHead>
            <TableRow>
              <TableHeaderCell>Code</TableHeaderCell>
              <TableHeaderCell>Label</TableHeaderCell>
              <TableHeaderCell>Min DPD</TableHeaderCell>
              <TableHeaderCell>Max DPD</TableHeaderCell>
              <TableHeaderCell>Tone</TableHeaderCell>
              <TableHeaderCell>
                <span className="sr-only">Remove</span>
              </TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((b, i) => (
              <TableRow key={i}>
                <TableCell>
                  <Input aria-label="Bucket code" size="small" value={b.code} onChange={(e) => update(i, { code: e.target.value.toUpperCase() })} />
                </TableCell>
                <TableCell>
                  <Input aria-label="Bucket label" size="small" value={b.label} onChange={(e) => update(i, { label: e.target.value })} />
                </TableCell>
                <TableCell>
                  <RuleValueInput type="number" size="small" integer min={0} label={`${b.label} minimum DPD`} value={b.minDpd} onChange={(v) => update(i, { minDpd: typeof v === "number" ? v : 0 })} />
                </TableCell>
                <TableCell>
                  <RuleValueInput type="number" size="small" integer min={0} label={`${b.label} maximum DPD`} placeholder="Open-ended" value={b.maxDpd} onChange={(v) => update(i, { maxDpd: typeof v === "number" ? v : null })} />
                </TableCell>
                <TableCell>
                  <Select aria-label="Bucket tone" size="small" value={b.tone} options={toneOptions} onChange={(e) => update(i, { tone: e.target.value as AgingBucket["tone"] })} />
                </TableCell>
                <TableCell>
                  <IconButton label={`Remove ${b.label}`} icon={<Trash2 className="size-4" />} variant="text" size="small" disabled={rows.length <= 1} onClick={() => setRows((r) => r.filter((_, idx) => idx !== i))} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <Button className="mt-3" variant="tertiary" size="small" iconBefore={<Plus className="size-4" />} onClick={() => setRows((r) => [...r, { code: `BUCKET_${r.length + 1}`, label: "New bucket", minDpd: 0, maxDpd: null, tone: "neutral" }])}>
          Add bucket
        </Button>
      </CardContent>
    </Card>
  );
}

function WorkflowsTab() {
  const db = useDb();
  const run = useRun();
  const { can } = useCurrentUser();
  return (
    <Card>
      <CardHeader layout="stack" actions={<Button as={Link} href="/admin/workflows" variant="tertiary" size="small">Edit steps</Button>}>
        <CardTitle>Approval workflows</CardTitle>
        <CardDescription>When enabled, the operation is routed through its approval steps; distinct authorised users decide each step in Approvals.</CardDescription>
      </CardHeader>
      <CardContent>
        <Stack gap="medium">
          {db.config.workflows.map((w) => (
            <Switch
              key={w.id}
              label={`${w.name} (${w.steps.length} step${w.steps.length === 1 ? "" : "s"})`}
              description={w.description}
              checked={w.enabled}
              disabled={!can("workflows.manage")}
              onCheckedChange={(c) => void run("setWorkflowEnabled", [w.action, c])}
            />
          ))}
        </Stack>
      </CardContent>
    </Card>
  );
}

function KycTab() {
  const db = useDb();
  const fmt = useFormat();
  const run = useRun();
  const docOptions = fmt.options("documentTypes");
  return (
    <Stack gap="medium">
      <Alert tone="info">A borrower&apos;s KYC becomes Verified once every required document type for their borrower type is verified.</Alert>
      {db.config.lookups.borrowerTypes.map((t) => {
        const req = db.config.kycRequirements.find((k) => k.borrowerType === t.code)?.documentTypes ?? [];
        return (
          <Card key={t.code}>
            <CardHeader>
              <CardTitle>{t.label}</CardTitle>
            </CardHeader>
            <CardContent>
              <RoleMultiSelect label={`Required documents for ${t.label}`} options={docOptions} value={req} onChange={(documentTypes) => run("saveKycRequirement", [{ borrowerType: t.code, documentTypes }])} />
            </CardContent>
          </Card>
        );
      })}
    </Stack>
  );
}

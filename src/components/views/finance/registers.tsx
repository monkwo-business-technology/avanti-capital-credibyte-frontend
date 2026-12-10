"use client";

import { useMemo, useState } from "react";
import { Archive, NotebookPen, Package, Plus, Undo2, Vault } from "lucide-react";
import {
  Alert,
  Button,
  ConfirmDialog,
  DataTable,
  Field,
  Grid,
  IconButton,
  Input,
  Modal,
  ModuleHeader,
  Select,
  StatCard,
  StatusBadge,
  SubmitButton,
  Tooltip,
  type DataTableColumn,
} from "@credigit/web-ui";

import { addMonths } from "@/lib/domain/dates";
import type { CommandArgs, CommandName } from "@/lib/domain/registry";
import { assetDepreciation } from "@/lib/domain/treasury";
import type { FinanceEntry, FinanceEntryKind, FixedAsset, Placement } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, useRun, useRunStrict } from "@/lib/store/hooks";

const num = (s: string) => Number(s.replace(/,/g, "")) || 0;

const kindLabels: Record<FinanceEntryKind, string> = { EXPENSE: "Expense", OTHER_INCOME: "Other income", BANK_BALANCE: "Bank balance" };

function useModalRun(onDone: () => void) {
  const strict = useRunStrict();
  const [error, setError] = useState<string | null>(null);
  const exec = async <K extends CommandName>(name: K, args: CommandArgs<K>) => {
    try {
      await strict(name, args);
      setError(null);
      onDone();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  return { exec, errorAlert: error ? <Alert tone="danger" title="Action not completed">{error}</Alert> : null };
}

// ---------------------------------------------------------------------------
// Income & expenses journal
// ---------------------------------------------------------------------------

export function FinanceEntriesView() {
  const db = useDb();
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const run = useRunStrict();
  const [adding, setAdding] = useState(false);
  const [reversing, setReversing] = useState<FinanceEntry | null>(null);
  const categoryLabel = (e: FinanceEntry) => (e.kind === "EXPENSE" ? fmt.lookup("expenseCategories", e.category) : e.kind === "OTHER_INCOME" ? fmt.lookup("incomeCategories", e.category) : "Closing bank balance");
  const latest = db.financeEntries.filter((e) => !e.reversed).map((e) => e.period).sort().at(-1);
  const inLatest = db.financeEntries.filter((e) => !e.reversed && e.period === latest);
  const columns: DataTableColumn<FinanceEntry>[] = [
    { id: "period", header: "Period", accessor: "period" },
    { id: "date", header: "Date", accessor: "date", cell: (r) => fmt.date(r.date) },
    { id: "kind", header: "Kind", accessor: (r) => kindLabels[r.kind] },
    { id: "category", header: "Category", accessor: (r) => categoryLabel(r) },
    { id: "description", header: "Description", accessor: "description" },
    { id: "amount", header: "Amount", accessor: "amount", numeric: true, cell: (r) => fmt.money(r.amount), csv: (r) => fmt.major(r.amount) },
    { id: "status", header: "Status", accessor: (r) => (r.reversed ? "REVERSED" : "POSTED"), cell: (r) => <StatusBadge status={r.reversed ? "REVERSED" : "POSTED"} tones={{ POSTED: "success", REVERSED: "danger" }} /> },
    { id: "by", header: "Recorded by", accessor: "createdBy" },
    {
      id: "actions",
      header: "",
      exportable: false,
      cell: (r) =>
        can("finance.manage") && !r.reversed ? (
          <Button size="small" variant="text" iconBefore={<Undo2 className="size-4" />} onClick={() => setReversing(r)}>
            Reverse
          </Button>
        ) : null,
    },
  ];
  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<NotebookPen className="size-6" />}
        eyebrow="Finance"
        title="Income & expenses"
        description="Operating expenses, other income (e.g. placement income) and closing bank balances by accounting period. These feed the financial statements."
        actions={
          can("finance.manage") ? (
            <Button iconBefore={<Plus className="size-4" />} onClick={() => setAdding(true)}>
              Record entry
            </Button>
          ) : undefined
        }
      />
      {latest && (
        <Grid columns={{ base: 1, sm: 3 }} gap="medium">
          <StatCard label={`Expenses ${latest}`} value={fmt.compact(inLatest.filter((e) => e.kind === "EXPENSE").reduce((a, e) => a + e.amount, 0))} tone="warning" />
          <StatCard label={`Other income ${latest}`} value={fmt.compact(inLatest.filter((e) => e.kind === "OTHER_INCOME").reduce((a, e) => a + e.amount, 0))} tone="success" />
          <StatCard label={`Bank balance ${latest}`} value={fmt.compact(inLatest.filter((e) => e.kind === "BANK_BALANCE").at(0)?.amount ?? 0)} tone="info" />
        </Grid>
      )}
      <DataTable
        label="Finance entries"
        columns={columns}
        data={db.financeEntries}
        getRowId={(r) => r.id}
        searchable
        filters={[
          { id: "period", label: "Period", columnId: "period" },
          { id: "kind", label: "Kind", columnId: "kind" },
          { id: "category", label: "Category", columnId: "category" },
        ]}
        exportFilename="finance-entries.csv"
      />
      {adding && <EntryModal onClose={() => setAdding(false)} />}
      {reversing && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setReversing(null)}
          tone="danger"
          title="Reverse entry?"
          description={`${categoryLabel(reversing)} ${fmt.money(reversing.amount)} (${reversing.period}). The entry stays on record as reversed.`}
          reason="required"
          minReasonLength={db.config.settings.minReasonLength}
          confirmLabel="Reverse"
          onConfirm={async (reason) => {
            await run("reverseFinanceEntry", [reversing.id, reason]);
            setReversing(null);
          }}
        />
      )}
    </div>
  );
}

function EntryModal({ onClose }: { onClose: () => void }) {
  const fmt = useFormat();
  const { exec, errorAlert } = useModalRun(onClose);
  const [kind, setKind] = useState<FinanceEntryKind>("EXPENSE");
  const [period, setPeriod] = useState(fmt.businessDate.slice(0, 7));
  const [date, setDate] = useState(fmt.businessDate);
  const [category, setCategory] = useState("");
  const [amount, setAmount] = useState("");
  const [description, setDescription] = useState("");
  const [reference, setReference] = useState("");
  const categoryOptions = kind === "EXPENSE" ? fmt.options("expenseCategories") : kind === "OTHER_INCOME" ? fmt.options("incomeCategories") : [];
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Record finance entry"
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton onClick={() => void exec("recordFinanceEntry", [{ kind, period, date, category: kind === "BANK_BALANCE" ? "BANK" : category, amount: fmt.toMinor(num(amount)), description, reference: reference || undefined }])}>Record</SubmitButton>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {errorAlert}
        <Grid columns={{ base: 1, md: 2 }} gap="medium">
          <Field label="Kind" required>
            <Select value={kind} onChange={(e) => { setKind(e.target.value as FinanceEntryKind); setCategory(""); }} options={(Object.keys(kindLabels) as FinanceEntryKind[]).map((k) => ({ value: k, label: kindLabels[k] }))} />
          </Field>
          {kind !== "BANK_BALANCE" && (
            <Field label="Category" required>
              <Select value={category} onChange={(e) => setCategory(e.target.value)} placeholder="Select a category" options={categoryOptions} />
            </Field>
          )}
          <Field label="Period" required>
            <Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
          </Field>
          <Field label="Date" required>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label={kind === "BANK_BALANCE" ? "Closing balance" : "Amount"} required>
            <Input prefix={fmt.currencySymbol} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="Reference" optional>
            <Input value={reference} onChange={(e) => setReference(e.target.value)} />
          </Field>
        </Grid>
        <Field label="Description" optional>
          <Input value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Placements
// ---------------------------------------------------------------------------

export function PlacementsView() {
  const db = useDb();
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const run = useRun();
  const [adding, setAdding] = useState(false);
  const active = db.placements.filter((p) => p.status === "ACTIVE");
  const columns: DataTableColumn<Placement>[] = [
    { id: "ref", header: "Reference", accessor: "ref" },
    { id: "institution", header: "Institution", accessor: (r) => fmt.lookup("placementInstitutions", r.institution) },
    { id: "amount", header: "Amount", accessor: "amount", numeric: true, cell: (r) => fmt.money(r.amount), csv: (r) => fmt.major(r.amount) },
    { id: "rate", header: "Rate", accessor: "annualRate", numeric: true, cell: (r) => (r.annualRate ? fmt.percent(r.annualRate) : "—") },
    { id: "start", header: "Start", accessor: "startDate", cell: (r) => fmt.date(r.startDate) },
    { id: "maturity", header: "Maturity", accessor: "maturityDate", cell: (r) => fmt.date(r.maturityDate) },
    { id: "status", header: "Status", accessor: "status", cell: (r) => <StatusBadge status={r.status} tones={{ ACTIVE: "brand", MATURED: "success", TERMINATED: "neutral" }} /> },
    {
      id: "actions",
      header: "",
      exportable: false,
      cell: (r) =>
        can("finance.manage") && r.status === "ACTIVE" ? (
          <span className="flex gap-1">
            <Button size="small" variant="text" onClick={() => void run("closePlacement", [r.id, "MATURED"])}>
              Matured
            </Button>
            <Button size="small" variant="text" onClick={() => void run("closePlacement", [r.id, "TERMINATED"])}>
              Terminate
            </Button>
          </span>
        ) : null,
    },
  ];
  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<Vault className="size-6" />}
        eyebrow="Finance"
        title="Placements"
        description="Funds placed with banks and other institutions. Active placements are current assets on the statement of financial position."
        actions={can("finance.manage") ? <Button iconBefore={<Plus className="size-4" />} onClick={() => setAdding(true)}>New placement</Button> : undefined}
      />
      <Grid columns={{ base: 1, sm: 2 }} gap="medium">
        <StatCard label="Active placements" value={fmt.compact(active.reduce((a, p) => a + p.amount, 0))} hint={`${active.length} placement(s)`} />
        <StatCard label="Maturing in 90 days" value={String(active.filter((p) => p.maturityDate <= addMonths(fmt.businessDate, 3)).length)} tone="info" />
      </Grid>
      {active.some((p) => p.institution === "TBC" || !p.annualRate) && <Alert tone="warning">Some placements are missing their institution or rate — the sample statement gave only the balance. Please complete them.</Alert>}
      <DataTable label="Placements" columns={columns} data={db.placements} getRowId={(r) => r.id} exportFilename="placements.csv" />
      {adding && <PlacementModal onClose={() => setAdding(false)} />}
    </div>
  );
}

function PlacementModal({ onClose }: { onClose: () => void }) {
  const fmt = useFormat();
  const { exec, errorAlert } = useModalRun(onClose);
  const [form, setForm] = useState({ institution: "", amount: "", annualRate: "", startDate: fmt.businessDate, maturityDate: addMonths(fmt.businessDate, 12) });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="New placement"
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton onClick={() => void exec("recordPlacement", [{ institution: form.institution, amount: fmt.toMinor(num(form.amount)), annualRate: Number(form.annualRate) || 0, startDate: form.startDate, maturityDate: form.maturityDate }])}>Record placement</SubmitButton>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {errorAlert}
        <Grid columns={{ base: 1, md: 2 }} gap="medium">
          <Field label="Institution" required>
            <Select value={form.institution} onChange={set("institution")} placeholder="Select" options={fmt.options("placementInstitutions")} />
          </Field>
          <Field label="Amount" required>
            <Input prefix={fmt.currencySymbol} inputMode="decimal" value={form.amount} onChange={set("amount")} />
          </Field>
          <Field label="Rate (p.a.)" optional>
            <Input inputMode="decimal" suffix="%" value={form.annualRate} onChange={set("annualRate")} />
          </Field>
          <Field label="Start date" required>
            <Input type="date" value={form.startDate} onChange={set("startDate")} />
          </Field>
          <Field label="Maturity date" required>
            <Input type="date" value={form.maturityDate} onChange={set("maturityDate")} />
          </Field>
        </Grid>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Fixed assets
// ---------------------------------------------------------------------------

type AssetRow = FixedAsset & { monthly: number; accumulated: number; nbv: number };

export function FixedAssetsView() {
  const db = useDb();
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const run = useRunStrict();
  const [adding, setAdding] = useState(false);
  const [disposing, setDisposing] = useState<FixedAsset | null>(null);
  const rows: AssetRow[] = useMemo(() => db.fixedAssets.map((a) => ({ ...a, ...assetDepreciation(a, fmt.businessDate, db.config), nbv: assetDepreciation(a, fmt.businessDate, db.config).netBookValue })), [db.fixedAssets, db.config, fmt.businessDate]);
  const inUse = rows.filter((r) => r.status === "IN_USE");
  const columns: DataTableColumn<AssetRow>[] = [
    {
      id: "name",
      header: "Asset",
      accessor: "name",
      cell: (r) => (
        <div className="min-w-36">
          <div className="font-semibold text-fg">{r.name}</div>
          {fmt.lookup("fixedAssetCategories", r.category) !== r.name && <div className="text-sm text-fg-muted">{fmt.lookup("fixedAssetCategories", r.category)}</div>}
        </div>
      ),
    },
    { id: "category", header: "Category", accessor: (r) => fmt.lookup("fixedAssetCategories", r.category), hidden: true },
    { id: "acquired", header: "Acquired", accessor: "acquiredOn", cell: (r) => fmt.date(r.acquiredOn) },
    { id: "cost", header: "Cost", accessor: "cost", numeric: true, cell: (r) => fmt.money(r.cost), csv: (r) => fmt.major(r.cost) },
    { id: "life", header: "Useful life", accessor: "usefulLifeMonths", numeric: true, cell: (r) => `${r.usefulLifeMonths} months` },
    { id: "monthly", header: "Monthly depreciation", accessor: "monthly", numeric: true, cell: (r) => fmt.money(r.monthly), csv: (r) => fmt.major(r.monthly) },
    { id: "accumulated", header: "Accumulated", accessor: "accumulated", numeric: true, cell: (r) => fmt.money(r.accumulated), csv: (r) => fmt.major(r.accumulated) },
    { id: "nbv", header: "Net book value", accessor: "nbv", numeric: true, cell: (r) => fmt.money(r.nbv), csv: (r) => fmt.major(r.nbv) },
    { id: "status", header: "Status", accessor: "status", cell: (r) => <StatusBadge status={r.status} tones={{ IN_USE: "success", DISPOSED: "neutral" }} label={r.status === "IN_USE" ? "In use" : "Disposed"} /> },
    {
      id: "actions",
      header: "",
      exportable: false,
      cell: (r) =>
        can("finance.manage") && r.status === "IN_USE" ? (
          <Tooltip content="Dispose">
            <IconButton label={`Dispose ${r.name}`} icon={<Archive className="size-4" />} variant="text" size="small" onClick={() => setDisposing(r)} />
          </Tooltip>
        ) : null,
    },
  ];
  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<Package className="size-6" />}
        eyebrow="Finance"
        title="Fixed assets"
        description="Office furniture, equipment and vehicles with straight-line depreciation. Presentation on the statement of financial position (cost or net book value) is a business rule."
        actions={can("finance.manage") ? <Button iconBefore={<Plus className="size-4" />} onClick={() => setAdding(true)}>New asset</Button> : undefined}
      />
      <Grid columns={{ base: 1, sm: 3 }} gap="medium">
        <StatCard label="Cost" value={fmt.compact(inUse.reduce((a, r) => a + r.cost, 0))} />
        <StatCard label="Net book value" value={fmt.compact(inUse.reduce((a, r) => a + r.nbv, 0))} tone="info" />
        <StatCard label="Monthly depreciation" value={fmt.compact(inUse.reduce((a, r) => a + r.monthly, 0))} tone="warning" />
      </Grid>
      <DataTable label="Fixed assets" columns={columns} data={rows} getRowId={(r) => r.id} exportFilename="fixed-assets.csv" />
      {adding && <AssetModal onClose={() => setAdding(false)} />}
      {disposing && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setDisposing(null)}
          tone="danger"
          title={`Dispose ${disposing.name}?`}
          confirmLabel="Dispose"
          onConfirm={async () => {
            await run("disposeFixedAsset", [disposing.id]);
            setDisposing(null);
          }}
        />
      )}
    </div>
  );
}

function AssetModal({ onClose }: { onClose: () => void }) {
  const db = useDb();
  const fmt = useFormat();
  const { exec, errorAlert } = useModalRun(onClose);
  const [form, setForm] = useState({ name: "", category: "", cost: "", acquiredOn: fmt.businessDate, usefulLifeMonths: "" });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="New fixed asset"
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton onClick={() => void exec("recordFixedAsset", [{ name: form.name, category: form.category, cost: fmt.toMinor(num(form.cost)), acquiredOn: form.acquiredOn, usefulLifeMonths: Number(form.usefulLifeMonths) || 0 }])}>Record asset</SubmitButton>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {errorAlert}
        <Grid columns={{ base: 1, md: 2 }} gap="medium">
          <Field label="Name" required>
            <Input value={form.name} onChange={set("name")} />
          </Field>
          <Field label="Category" required>
            <Select
              value={form.category}
              onChange={(e) => {
                const life = db.config.lookups.fixedAssetCategories.find((c) => c.code === e.target.value)?.meta?.usefulLifeMonths;
                setForm((f) => ({ ...f, category: e.target.value, usefulLifeMonths: life ? String(life) : f.usefulLifeMonths }));
              }}
              placeholder="Select"
              options={fmt.options("fixedAssetCategories")}
            />
          </Field>
          <Field label="Cost" required>
            <Input prefix={fmt.currencySymbol} inputMode="decimal" value={form.cost} onChange={set("cost")} />
          </Field>
          <Field label="Acquired on" required>
            <Input type="date" value={form.acquiredOn} onChange={set("acquiredOn")} />
          </Field>
          <Field label="Useful life (months)" required description="Defaults from the asset category configuration.">
            <Input type="number" min={1} value={form.usefulLifeMonths} onChange={set("usefulLifeMonths")} />
          </Field>
        </Grid>
      </div>
    </Modal>
  );
}

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Layers, Plus, Power, Rocket, Save, Trash2 } from "lucide-react";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Field,
  Grid,
  IconButton,
  Input,
  ModuleHeader,
  RuleValueInput,
  Select,
  Stack,
  StatusBadge,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Textarea,
  type RuleValue,
} from "@credigit/web-ui";

import { previewSchedule, validateProduct } from "@/lib/domain/commands";
import type { EligibilityRules, FeeRule, LoanProduct, WaterfallComponent } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, useRun } from "@/lib/store/hooks";
import { productStatusTones } from "@/lib/ui/status";

const waterfallLabels: Record<WaterfallComponent, string> = { PENALTY: "Penalties", FEE: "Fees", INTEREST: "Interest", PRINCIPAL: "Principal" };

function blankProduct(currency: string, today: string, firstFrequency: string, firstMethod: string, firstType: string): LoanProduct {
  return {
    id: "",
    code: "",
    name: "",
    description: "",
    borrowerType: firstType,
    currency,
    principalMin: 0,
    principalMax: 0,
    tenureMin: 1,
    tenureMax: 12,
    frequency: firstFrequency,
    interestMethod: firstMethod,
    annualRate: 0,
    gracePeriodDays: 0,
    fees: [],
    penalty: { type: "FLAT", value: 0 },
    waterfall: ["PENALTY", "FEE", "INTEREST", "PRINCIPAL"],
    eligibility: {
      minAge: null,
      maxAge: null,
      minMonthlyIncome: null,
      maxActiveLoans: null,
      maxDebtToIncome: null,
      collateralRequiredAbove: null,
      bureauCheckRequired: true,
      minBureauScore: null,
      maxBureauDefaults: null,
      automatedOnSubmit: true,
    },
    status: "DRAFT",
    version: 0,
    effectiveFrom: today,
    updatedAt: "",
  };
}

export function ProductEditorView({ productId }: { productId?: string }) {
  const db = useDb();
  const existing = db.products.find((p) => p.id === productId);
  if (productId && !existing) {
    return <EmptyState icon={<Layers className="size-6" />} title="Product not found" action={<Button as={Link} href="/admin/products">Back to products</Button>} />;
  }
  // Re-mount the form when the stored version changes (after save / activation).
  return <ProductForm key={`${existing?.id ?? "new"}-${existing?.version ?? 0}-${existing?.status ?? ""}`} existing={existing} />;
}

function ProductForm({ existing }: { existing?: LoanProduct }) {
  const db = useDb();
  const fmt = useFormat();
  const router = useRouter();
  const run = useRun();
  const { can } = useCurrentUser();
  const editable = can("products.manage");
  const lk = db.config.lookups;
  const [p, setP] = useState<LoanProduct>(() =>
    existing ? structuredClone(existing) : blankProduct(db.config.settings.currencyCode, fmt.businessDate, lk.repaymentFrequencies[0]?.code ?? "", lk.interestMethods[0]?.code ?? "", lk.borrowerTypes[0]?.code ?? ""),
  );
  const [showErrors, setShowErrors] = useState(false);
  const [sample, setSample] = useState({ amount: existing ? fmt.major(existing.principalMin) : 100_000, tenure: existing?.tenureMin ?? 6 });

  const errors = validateProduct(db.config, p);
  const set = <K extends keyof LoanProduct>(k: K, v: LoanProduct[K]) => setP((x) => ({ ...x, [k]: v }));
  const setElig = <K extends keyof EligibilityRules>(k: K, v: EligibilityRules[K]) => setP((x) => ({ ...x, eligibility: { ...x.eligibility, [k]: v } }));
  const moneyIn = (v: RuleValue) => (typeof v === "number" ? fmt.toMinor(v) : 0);
  const moneyNull = (v: RuleValue) => (typeof v === "number" ? fmt.toMinor(v) : null);
  const num = (v: RuleValue) => (typeof v === "number" ? v : 0);
  const numNull = (v: RuleValue) => (typeof v === "number" ? v : null);
  const money = { currency: fmt.currencyCode, currencySymbol: fmt.currencySymbol };

  const preview = useMemo(() => {
    try {
      if (errors.length) return null;
      return previewSchedule(db, p, fmt.toMinor(sample.amount), sample.tenure);
    } catch {
      return null;
    }
  }, [db, p, sample, fmt, errors.length]);

  const save = async () => {
    setShowErrors(true);
    if (errors.length) return;
    const r = await run("saveProduct", [p]);
    if (r?.id && !existing) router.replace(`/admin/products/${r.id}`);
  };

  const updateFee = (i: number, patch: Partial<FeeRule>) => set("fees", p.fees.map((f, idx) => (idx === i ? { ...f, ...patch } : f)));
  const move = (i: number, d: -1 | 1) => {
    const w = [...p.waterfall];
    [w[i], w[i + d]] = [w[i + d], w[i]];
    set("waterfall", w);
  };

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<Layers className="size-6" />}
        eyebrow="Loan products"
        title={existing ? `${existing.code} — ${existing.name}` : "New loan product"}
        description={existing ? `Version ${existing.version} · effective from ${fmt.date(existing.effectiveFrom)}` : "Products are created as Draft and activated separately."}
        badges={existing ? <StatusBadge status={existing.status} tones={productStatusTones} /> : undefined}
        actions={
          editable ? (
            <>
              <Button iconBefore={<Save className="size-4" />} onClick={save}>
                Save
              </Button>
              {existing && (existing.status === "DRAFT" || existing.status === "INACTIVE") && (
                <Button variant="secondary" iconBefore={<Rocket className="size-4" />} onClick={() => void run("activateProduct", [existing.id])}>
                  Activate
                </Button>
              )}
              {existing && existing.status === "ACTIVE" && (
                <Button variant="tertiary" iconBefore={<Power className="size-4" />} onClick={() => void run("deactivateProduct", [existing.id])}>
                  Deactivate
                </Button>
              )}
            </>
          ) : undefined
        }
      />

      {existing?.status === "PENDING_ACTIVATION" && (
        <Alert tone="info" title="Activation pending checker approval" action={<Button as={Link} href="/approvals" size="small" variant="tertiary">Open approvals</Button>}>
          A second administrator must approve this activation before the product is available for applications.
        </Alert>
      )}
      {existing && (
        <Alert tone="info" title="Contracted terms are protected">
          Existing loans keep the terms contracted when they were originated. Changes here apply to new applications only.
        </Alert>
      )}
      {showErrors && errors.length > 0 && (
        <Alert tone="danger" title="Fix these before saving">
          <ul className="list-disc pl-5">
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        </Alert>
      )}

      <Section title="Product definition">
        <Grid columns={{ base: 1, md: 2, xl: 3 }} gap="medium">
          <Field label="Product code" htmlFor="code" required>
            <Input id="code" value={p.code} disabled={!editable} onChange={(e) => set("code", e.target.value.toUpperCase())} />
          </Field>
          <Field label="Name" htmlFor="name" required>
            <Input id="name" value={p.name} disabled={!editable} onChange={(e) => set("name", e.target.value)} />
          </Field>
          <Field label="Borrower type" htmlFor="btype">
            <Select id="btype" value={p.borrowerType} disabled={!editable} options={fmt.options("borrowerTypes")} onChange={(e) => set("borrowerType", e.target.value)} />
          </Field>
          <Field label="Currency" htmlFor="currency" description="From system parameters">
            <Input id="currency" value={p.currency} disabled />
          </Field>
          <Field label="Effective from" htmlFor="eff">
            <Input id="eff" type="date" value={p.effectiveFrom} disabled={!editable} onChange={(e) => set("effectiveFrom", e.target.value)} />
          </Field>
          <Field label="Description" htmlFor="desc" className="md:col-span-2 xl:col-span-1">
            <Textarea id="desc" rows={2} value={p.description} disabled={!editable} onChange={(e) => set("description", e.target.value)} />
          </Field>
        </Grid>
      </Section>

      <Section title="Bounds & repayment">
        <Grid columns={{ base: 1, md: 2, xl: 4 }} gap="medium">
          <Field label="Minimum principal" required>
            <RuleValueInput type="money" {...money} value={fmt.major(p.principalMin)} disabled={!editable} onChange={(v) => set("principalMin", moneyIn(v))} />
          </Field>
          <Field label="Maximum principal" required>
            <RuleValueInput type="money" {...money} value={fmt.major(p.principalMax)} disabled={!editable} onChange={(v) => set("principalMax", moneyIn(v))} />
          </Field>
          <Field label="Minimum tenure (installments)" required>
            <RuleValueInput type="number" integer min={1} value={p.tenureMin} disabled={!editable} onChange={(v) => set("tenureMin", num(v))} />
          </Field>
          <Field label="Maximum tenure (installments)" required>
            <RuleValueInput type="number" integer min={1} value={p.tenureMax} disabled={!editable} onChange={(v) => set("tenureMax", num(v))} />
          </Field>
          <Field label="Repayment frequency" htmlFor="freq">
            <Select id="freq" value={p.frequency} disabled={!editable} options={fmt.options("repaymentFrequencies")} onChange={(e) => set("frequency", e.target.value)} />
          </Field>
          <Field label="Grace period" description="Days after due date before an installment is overdue">
            <RuleValueInput type="number" integer min={0} unit="days" value={p.gracePeriodDays} disabled={!editable} onChange={(v) => set("gracePeriodDays", num(v))} />
          </Field>
        </Grid>
      </Section>

      <Section title="Interest, fees & penalties">
        <Grid columns={{ base: 1, md: 2, xl: 4 }} gap="medium">
          <Field label="Interest method" htmlFor="method">
            <Select id="method" value={p.interestMethod} disabled={!editable} options={fmt.options("interestMethods")} onChange={(e) => set("interestMethod", e.target.value)} />
          </Field>
          <Field label="Annual interest rate">
            <RuleValueInput type="percent" min={0} step={0.5} value={p.annualRate} disabled={!editable} onChange={(v) => set("annualRate", num(v))} />
          </Field>
          <Field label="Late penalty rule" htmlFor="ptype">
            <Select
              id="ptype"
              value={p.penalty.type}
              disabled={!editable}
              options={[
                { value: "FLAT", label: "Flat amount per overdue installment" },
                { value: "PERCENT_OF_OVERDUE", label: "Percent of overdue amount" },
              ]}
              onChange={(e) => set("penalty", { ...p.penalty, type: e.target.value as LoanProduct["penalty"]["type"] })}
            />
          </Field>
          <Field label="Penalty value">
            {p.penalty.type === "FLAT" ? (
              <RuleValueInput type="money" {...money} value={fmt.major(p.penalty.value)} disabled={!editable} onChange={(v) => set("penalty", { ...p.penalty, value: moneyIn(v) })} />
            ) : (
              <RuleValueInput type="percent" value={p.penalty.value} disabled={!editable} onChange={(v) => set("penalty", { ...p.penalty, value: num(v) })} />
            )}
          </Field>
        </Grid>

        <div className="mt-6">
          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell>Fee label</TableHeaderCell>
                <TableHeaderCell>Code</TableHeaderCell>
                <TableHeaderCell>Type</TableHeaderCell>
                <TableHeaderCell>Value</TableHeaderCell>
                <TableHeaderCell>Timing</TableHeaderCell>
                <TableHeaderCell>
                  <span className="sr-only">Actions</span>
                </TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {p.fees.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6}>
                    <span className="text-fg-muted">No fees configured.</span>
                  </TableCell>
                </TableRow>
              )}
              {p.fees.map((f, i) => (
                <TableRow key={i}>
                  <TableCell>
                    <Input aria-label="Fee label" size="small" value={f.label} disabled={!editable} onChange={(e) => updateFee(i, { label: e.target.value })} />
                  </TableCell>
                  <TableCell>
                    <Input aria-label="Fee code" size="small" value={f.code} disabled={!editable} onChange={(e) => updateFee(i, { code: e.target.value.toUpperCase() })} />
                  </TableCell>
                  <TableCell>
                    <Select
                      aria-label="Fee type"
                      size="small"
                      value={f.type}
                      disabled={!editable}
                      options={[
                        { value: "PERCENT", label: "Percent of principal" },
                        { value: "FLAT", label: "Flat amount" },
                      ]}
                      onChange={(e) => updateFee(i, { type: e.target.value as FeeRule["type"], value: 0 })}
                    />
                  </TableCell>
                  <TableCell>
                    {f.type === "FLAT" ? (
                      <RuleValueInput type="money" size="small" label="Fee amount" {...money} value={fmt.major(f.value)} disabled={!editable} onChange={(v) => updateFee(i, { value: moneyIn(v) })} />
                    ) : (
                      <RuleValueInput type="percent" size="small" label="Fee percent" value={f.value} disabled={!editable} onChange={(v) => updateFee(i, { value: num(v) })} />
                    )}
                  </TableCell>
                  <TableCell>
                    <Select
                      aria-label="Fee timing"
                      size="small"
                      value={f.timing}
                      disabled={!editable}
                      options={[
                        { value: "UPFRONT", label: "Deducted at disbursement" },
                        { value: "AMORTIZED", label: "Amortised over installments" },
                      ]}
                      onChange={(e) => updateFee(i, { timing: e.target.value as FeeRule["timing"] })}
                    />
                  </TableCell>
                  <TableCell>
                    {editable && <IconButton label={`Remove ${f.label || "fee"}`} icon={<Trash2 className="size-4" />} variant="text" size="small" onClick={() => set("fees", p.fees.filter((_, idx) => idx !== i))} />}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {editable && (
            <Button
              className="mt-3"
              variant="tertiary"
              size="small"
              iconBefore={<Plus className="size-4" />}
              onClick={() => set("fees", [...p.fees, { code: `FEE${p.fees.length + 1}`, label: "", type: "PERCENT", value: 0, timing: "UPFRONT" }])}
            >
              Add fee
            </Button>
          )}
        </div>
      </Section>

      <Grid columns={{ base: 1, lg: 3 }} gap="medium">
        <Card>
          <CardHeader layout="stack">
            <CardTitle>Repayment allocation waterfall</CardTitle>
            <CardDescription>Order in which each payment settles an installment&apos;s components; any remainder goes to advance principal.</CardDescription>
          </CardHeader>
          <CardContent>
            <ol className="flex flex-col gap-2">
              {p.waterfall.map((c, i) => (
                <li key={c} className="squircle flex items-center gap-3 rounded-2xl bg-surface-sunken px-4 py-2">
                  <Badge tone="brand">{i + 1}</Badge>
                  <span className="flex-1 font-semibold text-fg">{waterfallLabels[c]}</span>
                  {editable && (
                    <>
                      <IconButton label={`Move ${waterfallLabels[c]} up`} icon={<ArrowUp className="size-4" />} variant="text" size="small" disabled={i === 0} onClick={() => move(i, -1)} />
                      <IconButton label={`Move ${waterfallLabels[c]} down`} icon={<ArrowDown className="size-4" />} variant="text" size="small" disabled={i === p.waterfall.length - 1} onClick={() => move(i, 1)} />
                    </>
                  )}
                </li>
              ))}
            </ol>
          </CardContent>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader layout="stack">
            <CardTitle>Eligibility & credit bureau rules</CardTitle>
            <CardDescription>Leave a value empty to switch that rule off.</CardDescription>
          </CardHeader>
          <CardContent>
            <Grid columns={{ base: 1, md: 2 }} gap="medium">
              <Field label="Minimum age">
                <RuleValueInput type="number" integer unit="years" value={p.eligibility.minAge} disabled={!editable} onChange={(v) => setElig("minAge", numNull(v))} />
              </Field>
              <Field label="Maximum age">
                <RuleValueInput type="number" integer unit="years" value={p.eligibility.maxAge} disabled={!editable} onChange={(v) => setElig("maxAge", numNull(v))} />
              </Field>
              <Field label="Minimum monthly income">
                <RuleValueInput type="money" {...money} value={p.eligibility.minMonthlyIncome === null ? null : fmt.major(p.eligibility.minMonthlyIncome)} disabled={!editable} onChange={(v) => setElig("minMonthlyIncome", moneyNull(v))} />
              </Field>
              <Field label="Maximum active loans">
                <RuleValueInput type="number" integer min={0} value={p.eligibility.maxActiveLoans} disabled={!editable} onChange={(v) => setElig("maxActiveLoans", numNull(v))} />
              </Field>
              <Field label="Maximum debt-to-income">
                <RuleValueInput type="percent" value={p.eligibility.maxDebtToIncome} disabled={!editable} onChange={(v) => setElig("maxDebtToIncome", numNull(v))} />
              </Field>
              <Field label="Collateral required above">
                <RuleValueInput type="money" {...money} value={p.eligibility.collateralRequiredAbove === null ? null : fmt.major(p.eligibility.collateralRequiredAbove)} disabled={!editable} onChange={(v) => setElig("collateralRequiredAbove", moneyNull(v))} />
              </Field>
              <Field label="Minimum credit bureau score">
                <RuleValueInput type="number" integer value={p.eligibility.minBureauScore} disabled={!editable} onChange={(v) => setElig("minBureauScore", numNull(v))} />
              </Field>
              <Field label="Maximum bureau defaults">
                <RuleValueInput type="number" integer min={0} value={p.eligibility.maxBureauDefaults} disabled={!editable} onChange={(v) => setElig("maxBureauDefaults", numNull(v))} />
              </Field>
              <Switch label="Credit bureau check required" description="Invoke the bureau connector during eligibility evaluation" checked={p.eligibility.bureauCheckRequired} disabled={!editable} onCheckedChange={(c) => setElig("bureauCheckRequired", c)} />
              <Switch label="Automated evaluation on submit" description="Run eligibility rules as soon as an application is submitted" checked={p.eligibility.automatedOnSubmit} disabled={!editable} onCheckedChange={(c) => setElig("automatedOnSubmit", c)} />
            </Grid>
          </CardContent>
        </Card>
      </Grid>

      <Card>
        <CardHeader layout="stack">
          <CardTitle>Schedule preview</CardTitle>
          <CardDescription>Sample schedule from the current (unsaved) settings, starting on the business date.</CardDescription>
        </CardHeader>
        <CardContent>
          <Stack gap="medium">
            <Grid columns={{ base: 1, md: 3 }} gap="medium">
              <Field label="Sample principal">
                <RuleValueInput type="money" {...money} value={sample.amount} onChange={(v) => setSample((s) => ({ ...s, amount: num(v) }))} />
              </Field>
              <Field label="Sample tenure">
                <RuleValueInput type="number" integer min={1} value={sample.tenure} onChange={(v) => setSample((s) => ({ ...s, tenure: Math.max(1, num(v)) }))} />
              </Field>
            </Grid>
            {preview ? (
              <Table>
                <TableHead>
                  <TableRow>
                    <TableHeaderCell numeric>#</TableHeaderCell>
                    <TableHeaderCell>Due date</TableHeaderCell>
                    <TableHeaderCell numeric>Opening</TableHeaderCell>
                    <TableHeaderCell numeric>Principal</TableHeaderCell>
                    <TableHeaderCell numeric>Interest</TableHeaderCell>
                    <TableHeaderCell numeric>Fee</TableHeaderCell>
                    <TableHeaderCell numeric>Installment</TableHeaderCell>
                    <TableHeaderCell numeric>Closing</TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {preview.map((i) => (
                    <TableRow key={i.no}>
                      <TableCell numeric>{i.no}</TableCell>
                      <TableCell>{fmt.date(i.dueDate)}</TableCell>
                      <TableCell numeric>{fmt.money(i.openingBalance)}</TableCell>
                      <TableCell numeric>{fmt.money(i.principal)}</TableCell>
                      <TableCell numeric>{fmt.money(i.interest)}</TableCell>
                      <TableCell numeric>{fmt.money(i.fee)}</TableCell>
                      <TableCell numeric>{fmt.money(i.principal + i.interest + i.fee)}</TableCell>
                      <TableCell numeric>{fmt.money(i.closingBalance)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <p className="text-sm text-fg-muted">Complete the product settings to see a preview.</p>
            )}
          </Stack>
        </CardContent>
      </Card>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

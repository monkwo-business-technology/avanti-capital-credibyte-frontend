"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { PiggyBank, UserPlus } from "lucide-react";
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DescriptionList,
  Field,
  Form,
  FormActions,
  Grid,
  Input,
  Modal,
  ModuleHeader,
  Select,
  SubmitButton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@credigit/web-ui";

import { addMonths } from "@/lib/domain/dates";
import { buildPayouts, investmentMonthlyInterest, tenorToMonths, validateInvestment, type InvestmentInput } from "@/lib/domain/treasury";
import { workflowFor } from "@/lib/domain/workflow";
import { useDb, useFormat, useRun, useRunStrict } from "@/lib/store/hooks";

const num = (s: string) => Number(s.replace(/,/g, "")) || 0;

export function NewInvestmentView() {
  const db = useDb();
  const fmt = useFormat();
  const router = useRouter();
  const run = useRun();
  const [investorId, setInvestorId] = useState(() => (typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("investor") ?? ""));
  const [amount, setAmount] = useState("");
  const [effectiveDate, setEffectiveDate] = useState(fmt.businessDate);
  const [tenorValue, setTenorValue] = useState("12");
  const [tenorUnit, setTenorUnit] = useState(db.config.lookups.tenorUnits[0]?.code ?? "");
  const [rate, setRate] = useState("");
  const [frequency, setFrequency] = useState(db.config.lookups.investmentPayoutFrequencies[0]?.code ?? "");
  const [officer, setOfficer] = useState("");
  const [notes, setNotes] = useState("");
  const [newInvestor, setNewInvestor] = useState(false);

  const input: InvestmentInput = {
    investorId,
    amount: fmt.toMinor(num(amount)),
    effectiveDate,
    tenor: { value: Number(tenorValue) || 0, unit: tenorUnit },
    annualRate: Number(rate) || 0,
    payoutFrequency: frequency,
    accountOfficerId: officer || undefined,
    notes: notes || undefined,
  };
  const preview = useMemo(() => {
    try {
      if (!(input.amount > 0) || !(input.tenor.value > 0) || !input.annualRate || !effectiveDate) return null;
      const months = tenorToMonths(db.config, input.tenor);
      const monthly = investmentMonthlyInterest(db.config, input.amount, input.annualRate);
      return { months, monthly, maturity: addMonths(effectiveDate, months), payouts: buildPayouts(db.config, input.amount, effectiveDate, months, monthly, frequency) };
    } catch {
      return null;
    }
  }, [db.config, input.amount, input.tenor.value, input.tenor.unit, input.annualRate, effectiveDate, frequency]); // eslint-disable-line react-hooks/exhaustive-deps
  const errors = investorId && amount && rate ? validateInvestment(db, input) : [];
  const wf = workflowFor(db.config, "INVESTMENT_BOOKING");

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader icon={<PiggyBank className="size-6" />} eyebrow="Treasury" title="Book investment" description="Record an investor's funding. Tenor can be set in months or years." />
      <Grid columns={{ base: 1, lg: 2 }} gap="medium">
        <Card>
          <CardContent>
            <Form
              onSubmit={async () => {
                const res = await run("bookInvestment", [input]);
                if (res?.id) router.push(`/investments/${res.id}`);
              }}
            >
              <Field label="Investor" required>
                <div className="flex gap-2">
                  <Select className="flex-1" value={investorId} onChange={(e) => setInvestorId(e.target.value)} placeholder="Select an investor" options={db.investors.filter((i) => i.status === "ACTIVE").map((i) => ({ value: i.id, label: `${i.name} (${i.ref})` }))} />
                  <Button type="button" variant="tertiary" iconBefore={<UserPlus className="size-4" />} onClick={() => setNewInvestor(true)}>
                    New
                  </Button>
                </div>
              </Field>
              <Grid columns={{ base: 1, md: 2 }} gap="medium">
                <Field label="Funding amount" required>
                  <Input prefix={fmt.currencySymbol} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
                </Field>
                <Field label="Effective date" required>
                  <Input type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />
                </Field>
                <Field label="Tenor" required>
                  <Input type="number" min={1} value={tenorValue} onChange={(e) => setTenorValue(e.target.value)} />
                </Field>
                <Field label="Tenor unit" required>
                  <Select value={tenorUnit} onChange={(e) => setTenorUnit(e.target.value)} options={fmt.options("tenorUnits")} />
                </Field>
                <Field label="Rate (per annum)" required>
                  <Input inputMode="decimal" suffix="%" value={rate} onChange={(e) => setRate(e.target.value)} />
                </Field>
                <Field label="Interest payout" required>
                  <Select value={frequency} onChange={(e) => setFrequency(e.target.value)} options={fmt.options("investmentPayoutFrequencies")} />
                </Field>
              </Grid>
              <Field label="Account officer" optional description="Defaults to the investor's account officer.">
                <Select value={officer} onChange={(e) => setOfficer(e.target.value)} placeholder="Investor's account officer" options={db.users.filter((u) => u.status === "ACTIVE").map((u) => ({ value: u.id, label: `${u.alias ?? u.name} — ${db.roles.find((r) => r.id === u.roleId)?.name ?? ""}` }))} />
              </Field>
              <Field label="Notes" optional>
                <Input value={notes} onChange={(e) => setNotes(e.target.value)} />
              </Field>
              {errors.length > 0 && (
                <Alert tone="warning" title="Check these values">
                  {errors.join(" ")}
                </Alert>
              )}
              {wf && <Alert tone="info">{`Booking is routed through "${wf.name}" (${wf.steps.map((s) => s.name).join(" → ")}). The investment becomes active when the last applicable step is approved.`}</Alert>}
              <FormActions>
                <Button type="button" variant="tertiary" onClick={() => router.back()}>
                  Cancel
                </Button>
                <SubmitButton type="submit">Book investment</SubmitButton>
              </FormActions>
            </Form>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Preview</CardTitle>
          </CardHeader>
          <CardContent>
            {preview ? (
              <div className="flex flex-col gap-4">
                <DescriptionList
                  columns={2}
                  items={[
                    { label: "Tenor", value: `${preview.months} months` },
                    { label: "Maturity date", value: fmt.date(preview.maturity) },
                    { label: "Funding interest per month", value: fmt.money(preview.monthly), mono: true },
                    { label: "Total interest", value: fmt.money(preview.monthly * preview.months), mono: true },
                  ]}
                />
                <Table>
                  <TableHead>
                    <TableRow>
                      <TableHeaderCell>#</TableHeaderCell>
                      <TableHeaderCell>Due</TableHeaderCell>
                      <TableHeaderCell numeric>Interest</TableHeaderCell>
                      <TableHeaderCell numeric>Principal</TableHeaderCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {preview.payouts.map((p) => (
                      <TableRow key={p.no}>
                        <TableCell>{p.no}</TableCell>
                        <TableCell>{fmt.date(p.dueDate)}</TableCell>
                        <TableCell numeric>{fmt.money(p.interest)}</TableCell>
                        <TableCell numeric>{p.principal ? fmt.money(p.principal) : "—"}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : (
              <p className="text-fg-muted">Enter amount, tenor and rate to preview the maturity date, monthly interest and payout schedule.</p>
            )}
          </CardContent>
        </Card>
      </Grid>
      {newInvestor && <NewInvestorModal onClose={(id) => { setNewInvestor(false); if (id) setInvestorId(id); }} />}
    </div>
  );
}

/** Registers an investor (used inline from booking and from the investors list). */
export function NewInvestorModal({ onClose }: { onClose: (id?: string) => void }) {
  const db = useDb();
  const fmt = useFormat();
  const run = useRunStrict();
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ type: db.config.lookups.investorTypes[0]?.code ?? "", name: "", phone: "", email: "", address: "", bankAccount: "", accountOfficerId: "" });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="New investor"
      footer={
        <>
          <Button variant="tertiary" onClick={() => onClose()}>
            Cancel
          </Button>
          <SubmitButton
            onClick={async () => {
              try {
                const res = await run("createInvestor", [{ ...form, accountOfficerId: form.accountOfficerId || undefined }]);
                onClose(res.id);
              } catch (e) {
                setError(e instanceof Error ? e.message : String(e));
              }
            }}
          >
            Create investor
          </SubmitButton>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {error && <Alert tone="danger">{error}</Alert>}
        <Grid columns={{ base: 1, md: 2 }} gap="medium">
          <Field label="Investor type" required>
            <Select value={form.type} onChange={set("type")} options={fmt.options("investorTypes")} />
          </Field>
          <Field label="Name" required>
            <Input value={form.name} onChange={set("name")} />
          </Field>
          <Field label="Phone" optional>
            <Input value={form.phone} onChange={set("phone")} />
          </Field>
          <Field label="Email" optional>
            <Input type="email" value={form.email} onChange={set("email")} />
          </Field>
          <Field label="Bank account" optional>
            <Input value={form.bankAccount} onChange={set("bankAccount")} />
          </Field>
          <Field label="Account officer" optional>
            <Select value={form.accountOfficerId} onChange={set("accountOfficerId")} placeholder="None" options={db.users.filter((u) => u.status === "ACTIVE").map((u) => ({ value: u.id, label: u.alias ?? u.name }))} />
          </Field>
        </Grid>
        <Field label="Address" optional>
          <Input value={form.address} onChange={set("address")} />
        </Field>
      </div>
    </Modal>
  );
}

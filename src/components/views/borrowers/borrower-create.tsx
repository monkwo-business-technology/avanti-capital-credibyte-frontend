"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { UserPlus } from "lucide-react";
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Chip,
  ChipList,
  Field,
  Form,
  FormActions,
  Grid,
  Input,
  ModuleHeader,
  PermissionGate,
  RadioGroup,
  Select,
  SubmitButton,
  Textarea,
} from "@credigit/web-ui";

import { requiredDocuments } from "@/lib/domain/commands";
import { useCurrentUser, useDb, useFormat, useRun } from "@/lib/store/hooks";

export function BorrowerCreateView() {
  const db = useDb();
  const fmt = useFormat();
  const router = useRouter();
  const run = useRun();
  const { can } = useCurrentUser();
  const types = db.config.lookups.borrowerTypes.filter((t) => t.status === "ACTIVE");
  const [type, setType] = useState(types[0]?.code ?? "");
  const [form, setForm] = useState({ name: "", primaryId: "", dateOfBirth: "", phone: "", email: "", address: "", employer: "", income: "", obligations: "", riskTier: "" });
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const typeItem = types.find((t) => t.code === type);
  const ageApplies = String(typeItem?.meta?.ageApplies ?? "false") === "true";
  const duplicate = form.primaryId.trim() && db.borrowers.find((b) => b.primaryId.toLowerCase() === form.primaryId.trim().toLowerCase());
  const docs = requiredDocuments(db.config, type);

  const submit = async () => {
    const result = await run("createBorrower", [
      {
        type,
        name: form.name.trim(),
        primaryId: form.primaryId.trim(),
        dateOfBirth: ageApplies && form.dateOfBirth ? form.dateOfBirth : undefined,
        phone: form.phone.trim(),
        email: form.email.trim(),
        address: form.address.trim(),
        employer: form.employer.trim() || undefined,
        monthlyIncome: fmt.toMinor(Number(form.income || 0)),
        monthlyObligations: fmt.toMinor(Number(form.obligations || 0)),
        riskTier: form.riskTier || undefined,
      },
    ]);
    if (result?.id) router.push(`/borrowers/${result.id}`);
  };

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader icon={<UserPlus className="size-6" />} eyebrow="Borrowers" title="Register borrower" description="Capture identity, contact and financial details. KYC starts as Pending." />
      <PermissionGate allowed={can("borrowers.create")}>
        <Grid columns={{ base: 1, lg: 3 }} gap="medium">
          <Card className="lg:col-span-2">
            <CardContent>
              <Form
                onSubmit={(e) => {
                  e.preventDefault();
                  submit();
                }}
              >
                <Field label="Borrower type" required>
                  <RadioGroup orientation="horizontal" value={type} onChange={setType} options={types.map((t) => ({ value: t.code, label: t.label }))} />
                </Field>
                <Grid columns={{ base: 1, md: 2 }} gap="medium">
                  <Field label={ageApplies ? "Full name" : "Legal entity name"} required>
                    <Input value={form.name} onChange={set("name")} autoComplete="off" />
                  </Field>
                  <Field label={ageApplies ? "Primary national ID" : "Registration number"} required error={duplicate ? "Duplicate identifier" : undefined}>
                    <Input value={form.primaryId} onChange={set("primaryId")} invalid={!!duplicate} autoComplete="off" />
                  </Field>
                  {ageApplies && (
                    <Field label="Date of birth" required>
                      <Input type="date" value={form.dateOfBirth} onChange={set("dateOfBirth")} max={fmt.businessDate} />
                    </Field>
                  )}
                  <Field label="Phone" required>
                    <Input type="tel" value={form.phone} onChange={set("phone")} />
                  </Field>
                  <Field label="Email" required>
                    <Input type="email" value={form.email} onChange={set("email")} />
                  </Field>
                  <Field label={ageApplies ? "Employer" : "Industry / sector"} optional>
                    <Input value={form.employer} onChange={set("employer")} />
                  </Field>
                  <Field label={ageApplies ? "Monthly income" : "Monthly revenue"} required>
                    <Input type="number" min={0} numeric prefix={fmt.currencySymbol} value={form.income} onChange={set("income")} />
                  </Field>
                  <Field label="Existing monthly obligations" description="Repayments on debts outside this institution">
                    <Input type="number" min={0} numeric prefix={fmt.currencySymbol} value={form.obligations} onChange={set("obligations")} />
                  </Field>
                  <Field label="Risk tier" optional>
                    <Select placeholder="Not rated" value={form.riskTier} onChange={set("riskTier")} options={fmt.options("riskTiers")} />
                  </Field>
                </Grid>
                <Field label="Address" required>
                  <Textarea value={form.address} onChange={set("address")} rows={2} />
                </Field>
                {duplicate && (
                  <Alert tone="danger" title="Duplicate identifier">
                    A borrower with this identifier already exists: <Link className="font-semibold text-link underline" href={`/borrowers/${duplicate.id}`}>{duplicate.name} ({duplicate.ref})</Link>.
                  </Alert>
                )}
                <FormActions>
                  <Button as={Link} href="/borrowers" variant="tertiary">
                    Cancel
                  </Button>
                  <SubmitButton type="submit" disabled={!!duplicate}>
                    Register borrower
                  </SubmitButton>
                </FormActions>
              </Form>
            </CardContent>
          </Card>
          <Card variant="filled">
            <CardHeader>
              <CardTitle>KYC documents required</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="mb-3 text-sm text-fg-muted">
                Configured for {typeItem?.label ?? "this borrower type"}. KYC becomes Verified once every required document is verified.
              </p>
              <ChipList>
                {docs.length ? docs.map((d) => <Chip key={d} tone="brand">{fmt.lookup("documentTypes", d)}</Chip>) : <Chip>None configured</Chip>}
              </ChipList>
            </CardContent>
          </Card>
        </Grid>
      </PermissionGate>
    </div>
  );
}

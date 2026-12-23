"use client";

import { Field, Grid, Input, Textarea } from "@credigit/web-ui";

import { mandatoryBorrowerFields, type BorrowerInput } from "@/lib/domain/commands";
import type { Borrower, Config } from "@/lib/domain/types";
import type { Formatters } from "@/lib/store/hooks";

export type BorrowerFormState = { name: string; primaryId: string; dateOfBirth: string; operatingSince: string; phone: string; whatsappNumber: string; email: string; address: string; employer: string; income: string; obligations: string };

export const emptyBorrowerForm: BorrowerFormState = { name: "", primaryId: "", dateOfBirth: "", operatingSince: "", phone: "", whatsappNumber: "", email: "", address: "", employer: "", income: "", obligations: "" };

export function borrowerFormFrom(b: Borrower, fmt: Formatters): BorrowerFormState {
  return {
    name: b.name,
    primaryId: b.primaryId,
    dateOfBirth: b.dateOfBirth ?? "",
    operatingSince: b.operatingSince ?? "",
    phone: b.phone,
    whatsappNumber: b.whatsappNumber ?? "",
    email: b.email,
    address: b.address,
    employer: b.employer ?? "",
    income: String(fmt.major(b.monthlyIncome)),
    obligations: String(fmt.major(b.monthlyObligations)),
  };
}

export function ageAppliesFor(config: Config, type: string): boolean {
  return String(config.lookups.borrowerTypes.find((t) => t.code === type)?.meta?.ageApplies ?? "false") === "true";
}

export function toBorrowerInput(config: Config, type: string, form: BorrowerFormState, fmt: Formatters, accountOfficerId?: string): BorrowerInput {
  return {
    type,
    name: form.name.trim(),
    primaryId: form.primaryId.trim(),
    dateOfBirth: ageAppliesFor(config, type) && form.dateOfBirth ? form.dateOfBirth : undefined,
    operatingSince: !ageAppliesFor(config, type) && form.operatingSince ? form.operatingSince : undefined,
    phone: form.phone.trim(),
    whatsappNumber: form.whatsappNumber.trim() || undefined,
    email: form.email.trim(),
    address: form.address.trim(),
    employer: form.employer.trim() || undefined,
    monthlyIncome: fmt.toMinor(Number(form.income || 0)),
    monthlyObligations: fmt.toMinor(Number(form.obligations || 0)),
    accountOfficerId,
  };
}

/** Borrower identity, contact and financial fields; which are mandatory comes from the borrower type's configuration. */
export function BorrowerFields({
  config,
  type,
  form,
  onChange,
  fmt,
  primaryIdError,
}: {
  config: Config;
  type: string;
  form: BorrowerFormState;
  onChange: (next: BorrowerFormState) => void;
  fmt: Formatters;
  primaryIdError?: string;
}) {
  const ageApplies = ageAppliesFor(config, type);
  const mandatory = new Set(mandatoryBorrowerFields(config, type));
  const req = (field: string) => (mandatory.has(field) ? { required: true } : { optional: true });
  const set = (k: keyof BorrowerFormState) => (e: { target: { value: string } }) => onChange({ ...form, [k]: e.target.value });
  return (
    <>
      <Grid columns={{ base: 1, md: 2 }} gap="medium">
        <Field label={ageApplies ? "Full name" : "Legal entity name"} {...req("name")}>
          <Input value={form.name} onChange={set("name")} autoComplete="off" />
        </Field>
        <Field label={ageApplies ? "Primary national ID" : "Registration number"} required error={primaryIdError}>
          <Input value={form.primaryId} onChange={set("primaryId")} invalid={!!primaryIdError} autoComplete="off" />
        </Field>
        {ageApplies ? (
          <Field label="Date of birth" {...req("dateOfBirth")}>
            <Input type="date" value={form.dateOfBirth} onChange={set("dateOfBirth")} max={fmt.businessDate} />
          </Field>
        ) : (
          <Field label="Operating since" description="Used for operating-tenure eligibility rules" {...req("operatingSince")}>
            <Input type="date" value={form.operatingSince} onChange={set("operatingSince")} max={fmt.businessDate} />
          </Field>
        )}
        <Field label="Phone" {...req("phone")}>
          <Input type="tel" value={form.phone} onChange={set("phone")} />
        </Field>
        <Field label="WhatsApp number" description="Lets officers open a WhatsApp chat with the borrower; may differ from the phone number" {...req("whatsappNumber")}>
          <Input type="tel" value={form.whatsappNumber} onChange={set("whatsappNumber")} />
        </Field>
        <Field label="Email" {...req("email")}>
          <Input type="email" value={form.email} onChange={set("email")} />
        </Field>
        <Field label={ageApplies ? "Employer" : "Industry / sector"} {...req("employer")}>
          <Input value={form.employer} onChange={set("employer")} />
        </Field>
        <Field label={ageApplies ? "Monthly income" : "Monthly revenue"} {...req("monthlyIncome")}>
          <Input type="number" min={0} numeric prefix={fmt.currencySymbol} value={form.income} onChange={set("income")} />
        </Field>
        <Field label="Existing monthly obligations" description="Repayments on debts outside this institution" {...req("monthlyObligations")}>
          <Input type="number" min={0} numeric prefix={fmt.currencySymbol} value={form.obligations} onChange={set("obligations")} />
        </Field>
      </Grid>
      <Field label="Address" {...req("address")}>
        <Textarea value={form.address} onChange={set("address")} rows={2} />
      </Field>
    </>
  );
}

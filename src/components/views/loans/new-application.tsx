"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { FilePlus2 } from "lucide-react";
import {
  Alert,
  Button,
  Card,
  ChipList,
  Chip,
  DescriptionList,
  Field,
  Grid,
  Input,
  ModuleHeader,
  PermissionGate,
  Select,
  Wizard,
} from "@credigit/web-ui";

import { previewSchedule, validateApplication } from "@/lib/domain/commands";
import { upfrontFees } from "@/lib/domain/schedule";
import { useCurrentUser, useDb, useFormat, useRun } from "@/lib/store/hooks";
import { kycTones } from "@/lib/ui/status";
import { ScheduleTable } from "./schedule-table";

export function NewApplicationView() {
  const db = useDb();
  const fmt = useFormat();
  const router = useRouter();
  const run = useRun();
  const { can } = useCurrentUser();

  const [borrowerId, setBorrowerId] = useState("");
  const [productId, setProductId] = useState("");
  const [amount, setAmount] = useState("");
  const [tenure, setTenure] = useState("");
  const [purpose, setPurpose] = useState("");
  const [step, setStep] = useState("borrower");

  useEffect(() => {
    const pre = new URLSearchParams(window.location.search).get("borrower");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of the deep-link query
    if (pre) setBorrowerId(pre);
  }, []);

  const borrower = db.borrowers.find((b) => b.id === borrowerId);
  const product = db.products.find((p) => p.id === productId);
  const products = db.products.filter((p) => p.status === "ACTIVE" && (!borrower || p.borrowerType === borrower.type));
  const amountMinor = amount ? fmt.toMinor(Number(amount.replace(/,/g, ""))) : 0;
  const tenureN = Number(tenure) || 0;
  const input = { borrowerId, productId, amount: amountMinor, tenure: tenureN, purpose };
  const errors = useMemo(() => (productId ? validateApplication(db, input) : []), [db, productId, borrowerId, amountMinor, tenureN, purpose]); // eslint-disable-line react-hooks/exhaustive-deps

  const preview = useMemo(() => {
    if (!product || amountMinor <= 0 || tenureN <= 0) return [];
    try {
      return previewSchedule(db, product, amountMinor, tenureN);
    } catch {
      return [];
    }
  }, [db, product, amountMinor, tenureN]);
  const upfront = product && amountMinor > 0 ? upfrontFees(db.config, amountMinor, product.fees) : 0;

  const save = async (submit: boolean) => {
    const res = await run("createApplication", [input, submit]);
    if (res?.id) router.push(`/loans/${res.id}`);
  };

  if (!can("applications.create")) return <PermissionGate allowed={false} description="Your role cannot create loan applications.">{null}</PermissionGate>;

  const borrowerOptions = db.borrowers.filter((b) => b.status === "ACTIVE").map((b) => ({ value: b.id, label: `${b.name} — ${b.ref} (${b.primaryId})` }));

  const steps = [
    {
      id: "borrower",
      title: "Borrower",
      description: "Select the applicant.",
      validate: () => (borrower ? true : "Select a borrower."),
      content: (
        <div className="flex flex-col gap-4">
          <Field label="Borrower" required>
            <Select
              value={borrowerId}
              onChange={(e) => {
                setBorrowerId(e.target.value);
                setProductId("");
              }}
              placeholder="Select a borrower"
              options={borrowerOptions}
            />
          </Field>
          {borrower && (
            <Card variant="filled" padding="medium">
              <DescriptionList
                columns={3}
                items={[
                  { label: "Type", value: fmt.lookup("borrowerTypes", borrower.type) },
                  { label: "KYC status", status: borrower.kycStatus, statusTones: kycTones },
                  { label: "Monthly income", value: fmt.money(borrower.monthlyIncome), mono: true },
                  { label: "Primary ID", value: borrower.primaryId, mono: true },
                  { label: "Risk tier", value: fmt.lookup("riskTiers", borrower.riskTier) },
                  { label: "Existing obligations", value: fmt.money(borrower.monthlyObligations), mono: true },
                ]}
              />
            </Card>
          )}
          {borrower && borrower.kycStatus !== "VERIFIED" && (
            <Alert tone="warning" title="KYC not verified">
              The application can be captured, but automated eligibility will fail the KYC rule until all mandatory documents are verified.{" "}
              <Link className="font-semibold underline" href={`/borrowers/${borrower.id}`}>
                Open borrower
              </Link>
            </Alert>
          )}
        </div>
      ),
    },
    {
      id: "product",
      title: "Product",
      description: "Active products for this borrower type.",
      validate: () => (product ? true : "Select a loan product."),
      content: (
        <div className="flex flex-col gap-4">
          <Field label="Loan product" required>
            <Select value={productId} onChange={(e) => setProductId(e.target.value)} placeholder="Select a product" options={products.map((p) => ({ value: p.id, label: `${p.code} — ${p.name}` }))} />
          </Field>
          {product && (
            <Card variant="filled" padding="medium">
              <p className="mb-4 text-fg-muted">{product.description}</p>
              <DescriptionList
                columns={3}
                items={[
                  { label: "Principal", value: `${fmt.money(product.principalMin)} – ${fmt.money(product.principalMax)}`, mono: true },
                  { label: "Tenure", value: `${product.tenureMin} – ${product.tenureMax} installments` },
                  { label: "Frequency", value: fmt.lookup("repaymentFrequencies", product.frequency) },
                  { label: "Interest", value: `${fmt.percent(product.annualRate)} p.a. · ${fmt.lookup("interestMethods", product.interestMethod)}` },
                  { label: "Grace period", value: `${product.gracePeriodDays} day(s)` },
                  {
                    label: "Fees",
                    value: product.fees.length ? (
                      <ChipList>
                        {product.fees.map((f) => (
                          <Chip key={f.code} size="small">
                            {f.label}: {f.type === "FLAT" ? fmt.money(f.value) : fmt.percent(f.value)} {f.timing === "UPFRONT" ? "upfront" : "amortised"}
                          </Chip>
                        ))}
                      </ChipList>
                    ) : (
                      "None"
                    ),
                  },
                ]}
              />
            </Card>
          )}
        </div>
      ),
    },
    {
      id: "terms",
      title: "Amount & tenure",
      description: product ? `Within ${fmt.money(product.principalMin)} – ${fmt.money(product.principalMax)}, ${product.tenureMin}–${product.tenureMax} installments.` : undefined,
      validate: () => (errors.length ? errors.join(" ") : true),
      content: (
        <div className="flex flex-col gap-4">
          <Grid columns={{ base: 1, md: 3 }} gap="medium">
            <Field label="Requested principal" required>
              <Input inputMode="decimal" prefix={fmt.currencySymbol} value={amount} onChange={(e) => setAmount(e.target.value)} numeric placeholder="0.00" />
            </Field>
            <Field label="Tenure (installments)" required>
              <Input type="number" min={product?.tenureMin} max={product?.tenureMax} value={tenure} onChange={(e) => setTenure(e.target.value)} />
            </Field>
            <Field label="Purpose" required>
              <Select value={purpose} onChange={(e) => setPurpose(e.target.value)} placeholder="Select purpose" options={fmt.options("loanPurposes")} />
            </Field>
          </Grid>
          {amount && tenure && errors.length > 0 && (
            <Alert tone="danger" title="Outside product rules">
              {errors.join(" ")}
            </Alert>
          )}
        </div>
      ),
    },
    {
      id: "schedule",
      title: "Schedule preview",
      description: "Indicative schedule from today's business date; final dates are set at disbursement.",
      content:
        preview.length > 0 && product ? (
          <div className="flex flex-col gap-4">
            <Grid columns={{ base: 1, sm: 3 }} gap="small">
              <Card variant="filled" padding="small">
                <p className="text-xs uppercase tracking-[0.08em] text-fg-subtle">Gross principal</p>
                <p className="font-mono text-xl font-bold text-fg">{fmt.money(amountMinor)}</p>
              </Card>
              <Card variant="filled" padding="small">
                <p className="text-xs uppercase tracking-[0.08em] text-fg-subtle">Upfront fees</p>
                <p className="font-mono text-xl font-bold text-fg">{fmt.money(upfront)}</p>
              </Card>
              <Card variant="filled" padding="small">
                <p className="text-xs uppercase tracking-[0.08em] text-fg-subtle">Net disbursement</p>
                <p className="font-mono text-xl font-bold text-fg">{fmt.money(amountMinor - upfront)}</p>
              </Card>
            </Grid>
            <ScheduleTable installments={preview} />
          </div>
        ) : (
          <Alert tone="info">Enter a valid amount and tenure to preview the schedule.</Alert>
        ),
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader icon={<FilePlus2 className="size-6" />} eyebrow="Origination" title="New loan application" description="Capture the application, preview the amortisation schedule and submit for automated eligibility." />
      <Card padding="large">
        <Wizard
          steps={steps}
          step={step}
          onStepChange={setStep}
          allowStepNavigation
          onSaveDraft={() => save(false)}
          onSubmit={() => save(true)}
          summaryTitle="Review & submit"
          summary={
            borrower && product ? (
              <DescriptionList
                columns={2}
                items={[
                  { label: "Borrower", value: `${borrower.name} (${borrower.ref})` },
                  { label: "Product", value: `${product.code} — ${product.name}` },
                  { label: "Requested principal", value: fmt.money(amountMinor), mono: true },
                  { label: "Tenure", value: `${tenureN} × ${fmt.lookup("repaymentFrequencies", product.frequency).toLowerCase()}` },
                  { label: "Purpose", value: fmt.lookup("loanPurposes", purpose) },
                  { label: "Interest", value: `${fmt.percent(product.annualRate)} p.a. ${fmt.lookup("interestMethods", product.interestMethod).toLowerCase()}` },
                  { label: "First installment", value: preview[0] ? fmt.money(preview[0].principal + preview[0].interest + preview[0].fee) : "—", mono: true },
                  { label: "Net disbursement", value: fmt.money(amountMinor - upfront), mono: true },
                ]}
              />
            ) : null
          }
          labels={{ submit: "Submit application", saveDraft: "Save draft" }}
        />
      </Card>
      <div>
        <Button as={Link} href="/applications" variant="text">
          Back to applications
        </Button>
      </div>
    </div>
  );
}

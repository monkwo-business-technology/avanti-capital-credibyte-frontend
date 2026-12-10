"use client";

import { useMemo, useState, type ReactNode } from "react";
import {
  Alert,
  Button,
  ConfirmDialog,
  DescriptionList,
  Field,
  Grid,
  Input,
  KeyValueGrid,
  Modal,
  OperationTimeline,
  RadioGroup,
  Select,
  SubmitButton,
  Switch,
  Textarea,
} from "@credigit/web-ui";

import { activeSchedule, positionOf, previewSchedule } from "@/lib/domain/commands";
import { computePosition, payoffQuote } from "@/lib/domain/ledger";
import { upfrontFees } from "@/lib/domain/schedule";
import type { Collateral, Loan, Repayment, RuleOutcome } from "@/lib/domain/types";
import type { CommandArgs, CommandName } from "@/lib/domain/registry";
import { currentStep, instantiateSteps, remainingSteps, workflowFor } from "@/lib/domain/workflow";
import { useDb, useFormat, useRunStrict } from "@/lib/store/hooks";
import { requestSteps } from "../governance/approvals";
import { ScheduleTable } from "./schedule-table";

/** Dialogs are mounted only while open, so their form state starts fresh each time. */
export type DialogProps = { loan: Loan; open: boolean; onOpenChange: (open: boolean) => void };

const parseMajor = (s: string) => Number(s.replace(/,/g, "")) || 0;

/** Runs a command from a modal: closes on success, keeps the modal open with the error inline on refusal. */
function useDialogRun(onDone: () => void) {
  const strict = useRunStrict();
  const [error, setError] = useState<string | null>(null);
  /** Runs a command; resolves true on success (and closes), false when refused (error shown inline). */
  const exec = async <K extends CommandName>(name: K, args: CommandArgs<K>, opts: { close?: boolean } = {}): Promise<boolean> => {
    try {
      await strict(name, args);
      setError(null);
      if (opts.close !== false) onDone();
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  };
  const errorAlert = error ? (
    <Alert tone="danger" title="Action not completed">
      {error}
    </Alert>
  ) : null;
  return { exec, errorAlert };
}

function Footer({ onCancel, children }: { onCancel: () => void; children: ReactNode }) {
  return (
    <>
      <Button variant="tertiary" onClick={onCancel}>
        Cancel
      </Button>
      {children}
    </>
  );
}

// -- Underwriting ---------------------------------------------------------------

export function DecisionDialog({ loan, open, onOpenChange, initial }: DialogProps & { initial: "APPROVED" | "RETURNED" | "REJECTED" }) {
  const fmt = useFormat();
  const db = useDb();
  const { exec, errorAlert } = useDialogRun(() => onOpenChange(false));
  const [outcome, setOutcome] = useState<string>(initial);
  const [amount, setAmount] = useState(String(fmt.major(loan.requestedAmount)));
  const [tenure, setTenure] = useState(String(loan.tenure));
  const [reasonCode, setReasonCode] = useState("");
  const [notes, setNotes] = useState("");
  const [conditions, setConditions] = useState("");
  const product = db.products.find((p) => p.id === loan.productId);
  const amountMinor = fmt.toMinor(parseMajor(amount));
  // Loan approval workflow: the pending request (if any) or the steps that would apply to this amount.
  const wf = workflowFor(db.config, "LOAN_APPROVAL");
  const request = db.requests.find((r) => r.status === "PENDING" && r.action === "LOAN_APPROVAL" && r.entityId === loan.id);
  const projected = wf && !request ? instantiateSteps(wf, { amount: fmt.major(amountMinor), tenure: Number(tenure) || 0 }, `${fmt.businessDate}T00:00:00.000Z`) : null;
  const stepsLeftAfterCurrent = request ? remainingSteps(request).length : (projected ?? []).filter((x) => x.status === "pending").length;
  const canRecommend = !!wf && stepsLeftAfterCurrent > 0;
  const stepName = request ? currentStep(request)?.name : projected?.find((x) => x.status === "current")?.name;
  const tenureN = Number(tenure) || 0;
  const reasonCategory = outcome === "REJECTED" ? "rejectionReasons" : "returnReasons";
  const preview = (() => {
    if ((outcome !== "APPROVED" && outcome !== "RECOMMENDED") || amountMinor <= 0 || tenureN <= 0) return [];
    try {
      return previewSchedule(db, loan.terms, amountMinor, tenureN);
    } catch {
      return [];
    }
  })();

  const submit = () => {
    const reason = outcome === "APPROVED" || outcome === "RECOMMENDED" ? undefined : [fmt.lookup(reasonCategory, reasonCode), notes.trim()].filter(Boolean).join(" — ");
    const approving = outcome === "APPROVED" || outcome === "RECOMMENDED";
    void exec("decideApplication", [
      loan.id,
      {
        outcome: outcome as "APPROVED" | "RECOMMENDED" | "REJECTED" | "RETURNED",
        amount: approving ? amountMinor : undefined,
        tenure: approving ? tenureN : undefined,
        reason: reasonCode ? reason : undefined,
        notes: notes || undefined,
        conditions: conditions || undefined,
      },
    ]);
  };

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="large"
      title="Underwriting decision"
      description={`${loan.ref} · requested ${fmt.money(loan.requestedAmount)} over ${loan.tenure} installments`}
      footer={
        <Footer onCancel={() => onOpenChange(false)}>
          <SubmitButton variant={outcome === "REJECTED" ? "danger" : "primary"} onClick={submit}>
            {outcome === "APPROVED" ? "Approve" : outcome === "RECOMMENDED" ? "Recommend" : outcome === "RETURNED" ? "Return for modification" : "Reject"}
          </SubmitButton>
        </Footer>
      }
    >
      <div className="flex flex-col gap-4">
        {errorAlert}
        {wf && (
          <Alert tone="info" title={`${wf.name}${stepName ? ` — current step: ${stepName}` : ""}`}>
            {canRecommend
              ? `${stepsLeftAfterCurrent} further approval step(s) apply to this amount. Recommend to pass it on, or approve within your role's approval limit.`
              : "This is the final applicable approval step."}
          </Alert>
        )}
        {request && <OperationTimeline steps={requestSteps(db, request, fmt.dateTime)} />}
        <RadioGroup
          label="Decision"
          orientation="horizontal"
          value={outcome}
          onChange={setOutcome}
          options={[
            { value: "APPROVED", label: "Approve" },
            ...(canRecommend ? [{ value: "RECOMMENDED", label: "Recommend to next step" }] : []),
            { value: "RETURNED", label: "Return for modification" },
            { value: "REJECTED", label: "Reject" },
          ]}
        />
        {outcome === "APPROVED" || outcome === "RECOMMENDED" ? (
          <>
            <Grid columns={{ base: 1, md: 2 }} gap="medium">
              <Field label="Approved principal" required description={product ? `Product range ${fmt.money(product.principalMin)} – ${fmt.money(product.principalMax)}` : undefined}>
                <Input prefix={fmt.currencySymbol} inputMode="decimal" numeric value={amount} onChange={(e) => setAmount(e.target.value)} />
              </Field>
              <Field label={`Approved tenure (${loan.terms.tenureUnit ? fmt.lookup("tenorUnits", loan.terms.tenureUnit).toLowerCase() : "installments"})`} required description={product ? `${product.tenureMin} – ${product.tenureMax}` : undefined}>
                <Input type="number" value={tenure} onChange={(e) => setTenure(e.target.value)} />
              </Field>
            </Grid>
            <Field label="Conditions" optional description="One condition per line; each must be marked satisfied before disbursement.">
              <Textarea value={conditions} onChange={(e) => setConditions(e.target.value)} placeholder="e.g. Perfect lien on collateral before disbursement" />
            </Field>
            <Field label="Notes" optional>
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
            {preview.length > 0 && amountMinor !== loan.requestedAmount && (
              <>
                <Alert tone="info" title="Schedule recalculated">
                  The repayment schedule will be regenerated for {fmt.money(amountMinor)}.
                </Alert>
                <ScheduleTable installments={preview} />
              </>
            )}
          </>
        ) : (
          <>
            <Field label={outcome === "REJECTED" ? "Rejection reason" : "Return reason"} required>
              <Select value={reasonCode} onChange={(e) => setReasonCode(e.target.value)} placeholder="Select a reason" options={fmt.options(reasonCategory)} />
            </Field>
            <Field label="Notes" description="Explain what must change or why the application is declined.">
              <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
            </Field>
          </>
        )}
      </div>
    </Modal>
  );
}

export function SignOffDialog({ loan, open, onOpenChange }: DialogProps) {
  const { exec, errorAlert } = useDialogRun(() => onOpenChange(false));
  const db = useDb();
  const system = (loan.manualEligibility ?? loan.automatedEligibility)?.overall;
  const [outcome, setOutcome] = useState<string>(system ?? "PASSED");
  const [notes, setNotes] = useState("");
  const override = !!system && system !== outcome;
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Manual eligibility sign-off"
      description={system ? `System result: ${system}` : "No system evaluation on file"}
      footer={
        <Footer onCancel={() => onOpenChange(false)}>
          <SubmitButton
            onClick={() => {
              void exec("signOffEligibility", [loan.id, outcome as RuleOutcome, notes]);
            }}
          >
            {override ? "Record override" : "Sign off"}
          </SubmitButton>
        </Footer>
      }
    >
      <div className="flex flex-col gap-4">
        {errorAlert}
        <RadioGroup
          label="Assessed outcome"
          orientation="horizontal"
          value={outcome}
          onChange={setOutcome}
          options={[
            { value: "PASSED", label: "Passed" },
            { value: "FLAGGED", label: "Flagged" },
            { value: "FAILED", label: "Failed" },
          ]}
        />
        {override && (
          <Alert tone="warning" title="Override">
            This differs from the system result and will be recorded as a manual override in the audit trail.
          </Alert>
        )}
        <Field label="Justification" required description={`At least ${db.config.settings.minReasonLength} characters.`}>
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

// -- Disbursement -----------------------------------------------------------------

export function DisburseDialog({ loan, open, onOpenChange }: DialogProps) {
  const fmt = useFormat();
  const db = useDb();
  const { exec, errorAlert } = useDialogRun(() => onOpenChange(false));
  const [date, setDate] = useState(fmt.businessDate);
  const [channel, setChannel] = useState("");
  const [accountRef, setAccountRef] = useState("");
  const [reference, setReference] = useState("");
  const gross = loan.approvedAmount ?? loan.requestedAmount;
  const fees = upfrontFees(db.config, gross, loan.terms.fees);
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Disburse loan"
      description={`${loan.ref} · ${loan.productName}`}
      footer={
        <Footer onCancel={() => onOpenChange(false)}>
          <SubmitButton
            onClick={() => {
              void exec("disburse", [loan.id, { date, channel, accountRef, reference }]);
            }}
          >
            Disburse {fmt.money(gross - fees)}
          </SubmitButton>
        </Footer>
      }
    >
      <div className="flex flex-col gap-4">
        {errorAlert}
        <KeyValueGrid
          columns={3}
          items={[
            { label: "Gross principal", value: fmt.money(gross), mono: true },
            { label: "Upfront fees", value: fmt.money(fees), mono: true },
            { label: "Net released", value: fmt.money(gross - fees), mono: true },
          ]}
        />
        <Grid columns={{ base: 1, md: 2 }} gap="medium">
          <Field label="Disbursement date" required>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Channel" required>
            <Select value={channel} onChange={(e) => setChannel(e.target.value)} placeholder="Select channel" options={fmt.options("disbursementChannels")} />
          </Field>
          <Field label="Beneficiary account" required>
            <Input value={accountRef} onChange={(e) => setAccountRef(e.target.value)} placeholder="Account number / wallet ID" />
          </Field>
          <Field label="Transaction reference" required>
            <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. TXN-1001" />
          </Field>
        </Grid>
      </div>
    </Modal>
  );
}

export function CancelDialog({ loan, open, onOpenChange }: DialogProps) {
  const fmt = useFormat();
  const db = useDb();
  const strict = useRunStrict();
  const [code, setCode] = useState("");
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={onOpenChange}
      tone="danger"
      title={`Cancel ${loan.ref}?`}
      description="The loan will move to Cancelled and can no longer be disbursed."
      reason="required"
      minReasonLength={db.config.settings.minReasonLength}
      confirmLabel="Cancel loan"
      onConfirm={async (reason) => {
        await strict("cancelLoan", [loan.id, [fmt.lookup("cancellationReasons", code), reason].filter((x) => x && x !== "—").join(" — ")]);
      }}
    >
      <Field label="Cancellation reason code">
        <Select value={code} onChange={(e) => setCode(e.target.value)} placeholder="Select a reason" options={fmt.options("cancellationReasons")} />
      </Field>
    </ConfirmDialog>
  );
}

// -- Repayments ----------------------------------------------------------------------

export function RepaymentDialog({ loan, open, onOpenChange }: DialogProps) {
  const fmt = useFormat();
  const db = useDb();
  const { exec, errorAlert } = useDialogRun(() => onOpenChange(false));
  const pos = positionOf(db, loan);
  const [date, setDate] = useState(fmt.businessDate);
  const [amount, setAmount] = useState(pos?.nextDue ? String(fmt.major(pos.overdueAmount || pos.nextDue.outstanding)) : "");
  const [method, setMethod] = useState("");
  const [reference, setReference] = useState("");
  const amountMinor = fmt.toMinor(parseMajor(amount));

  const preview = useMemo(() => {
    const schedule = activeSchedule(loan);
    if (!schedule || amountMinor <= 0) return null;
    const hypo: Repayment = {
      id: "__preview",
      reference: "__preview",
      date,
      amount: amountMinor,
      method,
      kind: "REGULAR",
      scheduleVersion: schedule.version,
      status: "POSTED",
      allocation: { penalty: 0, fee: 0, interest: 0, principal: 0, advance: 0 },
      postedBy: "",
      postedAt: "9999-12-31T23:59:59.999Z",
    };
    const p = computePosition(schedule, [...loan.repayments, hypo], {
      waterfall: loan.terms.waterfall,
      gracePeriodDays: loan.terms.gracePeriodDays,
      asOf: date > fmt.businessDate ? date : fmt.businessDate,
      roundingMode: db.config.settings.roundingMode,
    });
    return p.allocations.__preview;
  }, [loan, amountMinor, date, method, db.config.settings.roundingMode, fmt.businessDate]);

  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="large"
      title="Post repayment"
      description={`Allocation follows the contracted waterfall: ${loan.terms.waterfall.join(" → ")}`}
      footer={
        <Footer onCancel={() => onOpenChange(false)}>
          <SubmitButton
            onClick={() => {
              void exec("postRepayment", [loan.id, { date, amount: amountMinor, method, reference }]);
            }}
          >
            Post {fmt.money(amountMinor)}
          </SubmitButton>
        </Footer>
      }
    >
      <div className="flex flex-col gap-4">
        {errorAlert}
        {pos && (
          <KeyValueGrid
            columns={4}
            items={[
              { label: "Overdue", value: fmt.money(pos.overdueAmount), mono: true },
              { label: "Penalty outstanding", value: fmt.money(pos.penaltyOutstanding), mono: true },
              { label: "Next installment", value: pos.nextDue ? `${fmt.money(pos.nextDue.outstanding)} · ${fmt.date(pos.nextDue.dueDate)}` : "—", mono: true },
              { label: "Principal outstanding", value: fmt.money(pos.principalOutstanding), mono: true },
            ]}
          />
        )}
        <Grid columns={{ base: 1, md: 2 }} gap="medium">
          <Field label="Payment date" required>
            <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Amount" required>
            <Input prefix={fmt.currencySymbol} inputMode="decimal" numeric value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="Payment method" required>
            <Select value={method} onChange={(e) => setMethod(e.target.value)} placeholder="Select method" options={fmt.options("paymentMethods")} />
          </Field>
          <Field label="External reference" required description="Duplicate references on this loan are rejected.">
            <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. PAY-501" />
          </Field>
        </Grid>
        {preview && (
          <div>
            <p className="mb-2 font-mono text-xs uppercase tracking-[0.08em] text-fg-subtle">Allocation preview</p>
            <KeyValueGrid
              columns={4}
              items={[
                { label: "Penalty", value: fmt.money(preview.penalty), mono: true },
                { label: "Fees", value: fmt.money(preview.fee), mono: true },
                { label: "Interest", value: fmt.money(preview.interest), mono: true },
                { label: "Principal", value: fmt.money(preview.principal), mono: true },
                ...(preview.advance ? [{ label: "Advance credit", value: fmt.money(preview.advance), mono: true }] : []),
              ]}
            />
          </div>
        )}
      </div>
    </Modal>
  );
}

export function PayoffDialog({ loan, open, onOpenChange }: DialogProps) {
  const fmt = useFormat();
  const db = useDb();
  const { exec, errorAlert } = useDialogRun(() => onOpenChange(false));
  const [date, setDate] = useState(fmt.businessDate);
  const [method, setMethod] = useState("");
  const [reference, setReference] = useState("");
  const quote = useMemo(() => {
    const schedule = activeSchedule(loan);
    const pos = positionOf(db, loan, date);
    if (!schedule || !pos) return null;
    return payoffQuote(schedule, pos.installments, date, db.config.settings.roundingMode);
  }, [db, loan, date]);
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Early payoff / settlement"
      description="Quote = outstanding principal + due and accrued interest + due fees and penalties."
      footer={
        <Footer onCancel={() => onOpenChange(false)}>
          <SubmitButton
            disabled={!quote}
            onClick={() => {
              if (quote) void exec("postRepayment", [loan.id, { date, amount: quote.total, method, reference, kind: "PAYOFF" }]);
            }}
          >
            Post settlement {quote ? fmt.money(quote.total) : ""}
          </SubmitButton>
        </Footer>
      }
    >
      <div className="flex flex-col gap-4">
        {errorAlert}
        <Field label="Settlement date" required>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        {quote && (
          <KeyValueGrid
            columns={3}
            items={[
              { label: "Principal", value: fmt.money(quote.principal), mono: true },
              { label: "Accrued interest", value: fmt.money(quote.interest), mono: true },
              { label: "Fees", value: fmt.money(quote.fees), mono: true },
              { label: "Penalties", value: fmt.money(quote.penalties), mono: true },
              { label: "Payoff amount", value: fmt.money(quote.total), mono: true },
            ]}
          />
        )}
        <Grid columns={{ base: 1, md: 2 }} gap="medium">
          <Field label="Payment method" required>
            <Select value={method} onChange={(e) => setMethod(e.target.value)} placeholder="Select method" options={fmt.options("paymentMethods")} />
          </Field>
          <Field label="External reference" required>
            <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="e.g. PAY-900" />
          </Field>
        </Grid>
      </div>
    </Modal>
  );
}

export function ReverseDialog({ loan, repayment, onClose }: { loan: Loan; repayment: Repayment | null; onClose: () => void }) {
  const fmt = useFormat();
  const db = useDb();
  const strict = useRunStrict();
  const [code, setCode] = useState("");
  return (
    <ConfirmDialog
      open={!!repayment}
      onOpenChange={(o) => !o && onClose()}
      tone="danger"
      title={repayment ? `Reverse payment ${repayment.reference}?` : "Reverse payment"}
      description={repayment ? `${fmt.money(repayment.amount)} on ${fmt.date(repayment.date)}. Balances are restored; the payment record is kept as Reversed.` : undefined}
      reason="required"
      minReasonLength={db.config.settings.minReasonLength}
      confirmLabel="Reverse payment"
      onConfirm={async (reason) => {
        if (!repayment) return;
        const label = code ? fmt.lookup("reversalReasons", code) : "";
        await strict("reverseRepayment", [loan.id, repayment.id, [label, reason].filter(Boolean).join(" — ")]);
      }}
    >
      <Field label="Reversal reason code">
        <Select value={code} onChange={(e) => setCode(e.target.value)} placeholder="Select a reason" options={fmt.options("reversalReasons")} />
      </Field>
    </ConfirmDialog>
  );
}

// -- Collections & restructuring -------------------------------------------------------

export function WaiverDialog({ loan, open, onOpenChange }: DialogProps) {
  const fmt = useFormat();
  const db = useDb();
  const { exec, errorAlert } = useDialogRun(() => onOpenChange(false));
  const pos = positionOf(db, loan);
  const [amount, setAmount] = useState(pos ? String(fmt.major(pos.penaltyOutstanding)) : "");
  const [code, setCode] = useState("");
  const [notes, setNotes] = useState("");
  const mc = !!workflowFor(db.config, "PENALTY_WAIVER");
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Request penalty waiver"
      description={`Outstanding penalty ${fmt.money(pos?.penaltyOutstanding ?? 0)}`}
      footer={
        <Footer onCancel={() => onOpenChange(false)}>
          <SubmitButton
            onClick={() => {
              const reason = [code ? fmt.lookup("waiverReasons", code) : "", notes.trim()].filter(Boolean).join(" — ");
              void exec("requestPenaltyWaiver", [loan.id, fmt.toMinor(parseMajor(amount)), reason]);
            }}
          >
            {mc ? "Submit for approval" : "Waive penalty"}
          </SubmitButton>
        </Footer>
      }
    >
      <div className="flex flex-col gap-4">
        {errorAlert}
        {mc && <Alert tone="info">The waiver goes through the approval workflow: the penalty balance stays unchanged until the last applicable step is approved.</Alert>}
        <Field label="Waiver amount" required>
          <Input prefix={fmt.currencySymbol} inputMode="decimal" numeric value={amount} onChange={(e) => setAmount(e.target.value)} />
        </Field>
        <Field label="Reason" required>
          <Select value={code} onChange={(e) => setCode(e.target.value)} placeholder="Select a reason" options={fmt.options("waiverReasons")} />
        </Field>
        <Field label="Notes" optional>
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

export function RestructureDialog({ loan, open, onOpenChange }: DialogProps) {
  const fmt = useFormat();
  const db = useDb();
  const { exec, errorAlert } = useDialogRun(() => onOpenChange(false));
  const pos = positionOf(db, loan);
  const [tenure, setTenure] = useState("12");
  const [rate, setRate] = useState(String(loan.terms.annualRate));
  const [capitalize, setCapitalize] = useState(false);
  const [reason, setReason] = useState("");
  const principal = (pos?.principalOutstanding ?? 0) + (capitalize && pos ? pos.interestOutstanding + pos.feeOutstanding + pos.penaltyOutstanding : 0);
  const tenureN = Number(tenure) || 0;
  const rateN = Number(rate);
  const preview = useMemo(() => {
    if (principal <= 0 || tenureN <= 0 || Number.isNaN(rateN)) return [];
    try {
      return previewSchedule(db, { ...loan.terms, annualRate: rateN, fees: [] }, principal, tenureN);
    } catch {
      return [];
    }
  }, [db, loan.terms, principal, tenureN, rateN]);
  const mc = !!workflowFor(db.config, "RESTRUCTURE");
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      size="large"
      title="Restructure loan"
      description="A new schedule version is generated; the current schedule is preserved in history."
      footer={
        <Footer onCancel={() => onOpenChange(false)}>
          <SubmitButton
            onClick={() => {
              void exec("restructureLoan", [loan.id, { tenure: tenureN, annualRate: rateN, capitalizeArrears: capitalize, reason }]);
            }}
          >
            {mc ? "Submit for approval" : "Restructure"}
          </SubmitButton>
        </Footer>
      }
    >
      <div className="flex flex-col gap-4">
        {errorAlert}
        <Grid columns={{ base: 1, md: 2 }} gap="medium">
          <Field label="New tenure (installments)" required>
            <Input type="number" min={1} value={tenure} onChange={(e) => setTenure(e.target.value)} />
          </Field>
          <Field label="Annual interest rate" required>
            <Input inputMode="decimal" suffix="%" value={rate} onChange={(e) => setRate(e.target.value)} />
          </Field>
        </Grid>
        <Switch checked={capitalize} onCheckedChange={setCapitalize} label="Capitalise arrears" description="Add outstanding interest, fees and penalties to the restructured principal." />
        <Field label="Reason" required>
          <Textarea value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <DescriptionList columns={2} items={[{ label: "Restructured principal", value: fmt.money(principal), mono: true }, { label: "New installments", value: String(tenureN) }]} />
        {preview.length > 0 && <ScheduleTable installments={preview} />}
      </div>
    </Modal>
  );
}

export function WriteOffDialog({ loan, open, onOpenChange }: DialogProps) {
  const fmt = useFormat();
  const db = useDb();
  const { exec, errorAlert } = useDialogRun(() => onOpenChange(false));
  const pos = positionOf(db, loan);
  const [code, setCode] = useState("");
  const [notes, setNotes] = useState("");
  const mc = !!workflowFor(db.config, "WRITE_OFF");
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title={`Write off ${loan.ref}`}
      footer={
        <Footer onCancel={() => onOpenChange(false)}>
          <SubmitButton
            variant="danger"
            onClick={() => {
              void exec("writeOffLoan", [loan.id, code, notes]);
            }}
          >
            {mc ? "Submit for approval" : "Write off"}
          </SubmitButton>
        </Footer>
      }
    >
      <div className="flex flex-col gap-4">
        {errorAlert}
        {pos && (
          <KeyValueGrid
            columns={3}
            items={[
              { label: "Principal", value: fmt.money(pos.principalOutstanding), mono: true },
              { label: "Interest & fees", value: fmt.money(pos.interestOutstanding + pos.feeOutstanding), mono: true },
              { label: "Penalties", value: fmt.money(pos.penaltyOutstanding), mono: true },
            ]}
          />
        )}
        <Field label="Write-off reason" required>
          <Select value={code} onChange={(e) => setCode(e.target.value)} placeholder="Select a reason" options={fmt.options("writeOffReasons")} />
        </Field>
        <Field label="Notes" optional>
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

export function CollectionDialog({ loan, open, onOpenChange }: DialogProps) {
  const fmt = useFormat();
  const db = useDb();
  const { exec, errorAlert } = useDialogRun(() => onOpenChange(false));
  const pos = positionOf(db, loan);
  const [channel, setChannel] = useState("");
  const [notes, setNotes] = useState("");
  const [followUp, setFollowUp] = useState("");
  const [withPtp, setWithPtp] = useState(false);
  const [ptpAmount, setPtpAmount] = useState(pos ? String(fmt.major(pos.overdueAmount)) : "");
  const [ptpDate, setPtpDate] = useState("");
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Log collection activity"
      description={pos ? `${fmt.money(pos.overdueAmount)} overdue · ${pos.maxDpd} DPD` : undefined}
      footer={
        <Footer onCancel={() => onOpenChange(false)}>
          <SubmitButton
            onClick={() => {
              void (async () => {
                if (!(await exec("logCollectionActivity", [loan.id, { channel, notes, nextFollowUp: followUp || undefined }], { close: !withPtp }))) return;
                if (withPtp) await exec("recordPromise", [loan.id, { amount: fmt.toMinor(parseMajor(ptpAmount)), promiseDate: ptpDate }]);
              })();
            }}
          >
            Save
          </SubmitButton>
        </Footer>
      }
    >
      <div className="flex flex-col gap-4">
        {errorAlert}
        <Grid columns={{ base: 1, md: 2 }} gap="medium">
          <Field label="Channel" required>
            <Select value={channel} onChange={(e) => setChannel(e.target.value)} placeholder="Select channel" options={fmt.options("collectionChannels")} />
          </Field>
          <Field label="Next follow-up" optional>
            <Input type="date" value={followUp} onChange={(e) => setFollowUp(e.target.value)} />
          </Field>
        </Grid>
        <Field label="Notes" required>
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
        <Switch checked={withPtp} onCheckedChange={setWithPtp} label="Record Promise-to-Pay" />
        {withPtp && (
          <Grid columns={{ base: 1, md: 2 }} gap="medium">
            <Field label="Promised amount" required>
              <Input prefix={fmt.currencySymbol} inputMode="decimal" numeric value={ptpAmount} onChange={(e) => setPtpAmount(e.target.value)} />
            </Field>
            <Field label="Promise date" required>
              <Input type="date" min={fmt.businessDate} value={ptpDate} onChange={(e) => setPtpDate(e.target.value)} />
            </Field>
          </Grid>
        )}
      </div>
    </Modal>
  );
}

export function CollateralDialog({ loan, open, onOpenChange }: DialogProps) {
  const fmt = useFormat();
  const { exec, errorAlert } = useDialogRun(() => onOpenChange(false));
  const [typeCode, setTypeCode] = useState("");
  const [description, setDescription] = useState("");
  const [valuation, setValuation] = useState("");
  const [lienStatus, setLienStatus] = useState<Collateral["lienStatus"]>("PENDING");
  const [verification, setVerification] = useState<Collateral["verification"]>("PENDING");
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="Record collateral"
      footer={
        <Footer onCancel={() => onOpenChange(false)}>
          <SubmitButton
            onClick={() => {
              void exec("addCollateral", [loan.id, { typeCode, description, valuation: fmt.toMinor(parseMajor(valuation)), lienStatus, verification }]);
            }}
          >
            Save collateral
          </SubmitButton>
        </Footer>
      }
    >
      <div className="flex flex-col gap-4">
        {errorAlert}
        <Grid columns={{ base: 1, md: 2 }} gap="medium">
          <Field label="Collateral type" required>
            <Select value={typeCode} onChange={(e) => setTypeCode(e.target.value)} placeholder="Select type" options={fmt.options("collateralTypes")} />
          </Field>
          <Field label="Valuation" required>
            <Input prefix={fmt.currencySymbol} inputMode="decimal" numeric value={valuation} onChange={(e) => setValuation(e.target.value)} />
          </Field>
        </Grid>
        <Field label="Description" required>
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Toyota Corolla 2018 (LND-482-AA)" />
        </Field>
        <Grid columns={{ base: 1, md: 2 }} gap="medium">
          <Field label="Lien / encumbrance">
            <Select
              value={lienStatus}
              onChange={(e) => setLienStatus(e.target.value as Collateral["lienStatus"])}
              options={[
                { value: "NONE", label: "None" },
                { value: "PENDING", label: "Pending registration" },
                { value: "REGISTERED", label: "Registered" },
              ]}
            />
          </Field>
          <Field label="Verification">
            <Select
              value={verification}
              onChange={(e) => setVerification(e.target.value as Collateral["verification"])}
              options={[
                { value: "PENDING", label: "Pending" },
                { value: "VERIFIED", label: "Verified" },
                { value: "REJECTED", label: "Rejected" },
              ]}
            />
          </Field>
        </Grid>
      </div>
    </Modal>
  );
}

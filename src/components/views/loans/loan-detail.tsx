"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import {
  Ban,
  Banknote,
  CalendarClock,
  ChevronDown,
  FileCheck2,
  FileSearch,
  Gavel,
  HandCoins,
  Landmark,
  PhoneCall,
  Pencil,
  PlayCircle,
  ReceiptText,
  RefreshCcw,
  Send,
  ShieldCheck,
  Trash2,
  Undo2,
} from "lucide-react";
import {
  Alert,
  Button,
  buttonStyles,
  ChecklistPanel,
  EmptyState,
  EntityHeader,
  Menu,
  Tabs,
  type MenuItem,
} from "@credigit/web-ui";

import { WhatsAppLink } from "@/components/whatsapp-link";
import { disbursementReadiness, isServicing, positionOf } from "@/lib/domain/commands";
import { daysBetween } from "@/lib/domain/dates";
import { dueText } from "@/lib/domain/reminders";
import type { Loan } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, useRun } from "@/lib/store/hooks";
import { loanStatusLabels, loanStatusTones } from "@/lib/ui/status";
import {
  CancelDialog,
  CollectionDialog,
  DecisionDialog,
  DisburseDialog,
  PayoffDialog,
  RepaymentDialog,
  RestructureDialog,
  SignOffDialog,
  WaiverDialog,
  WriteOffDialog,
} from "./loan-dialogs";
import { loanExtraTabs } from "./loan-extras";
import { ApprovalConditionsPanel, BureauRetryAlert, EditApplicationDialog, LoanDocumentsTab } from "./loan-origination";
import { AuditTab, CollateralTab, CollectionsTab, EligibilityTab, OverviewTab, RepaymentsTab, ScheduleTab, StatementTab } from "./loan-tabs";

type DialogId = "edit" | "decision" | "signoff" | "disburse" | "cancel" | "repay" | "payoff" | "waiver" | "restructure" | "writeoff" | "collect" | null;

export function LoanDetailView({ id }: { id: string }) {
  const db = useDb();
  const loan = db.loans.find((l) => l.id === id);
  if (!loan) {
    return (
      <EmptyState
        icon={<Landmark className="size-6" />}
        title="Loan not found"
        description="It may belong to another environment or the demo data was reset."
        action={
          <Button as={Link} href="/applications">
            Back to applications
          </Button>
        }
      />
    );
  }
  return <LoanDetail loan={loan} />;
}

function LoanDetail({ loan }: { loan: Loan }) {
  const db = useDb();
  const fmt = useFormat();
  const run = useRun();
  const { can } = useCurrentUser();
  const [dialog, setDialog] = useState<DialogId>(null);
  const [decisionOutcome, setDecisionOutcome] = useState<"APPROVED" | "RETURNED" | "REJECTED">("APPROVED");
  const borrower = db.borrowers.find((b) => b.id === loan.borrowerId);
  const pos = loan.disbursement ? positionOf(db, loan) : undefined;
  const servicing = isServicing(loan);
  const s = loan.status;

  const open = (d: DialogId) => () => setDialog(d);
  const actions: ReactNode[] = [];
  const more: MenuItem[] = [];

  if (s === "DRAFT" || s === "RETURNED") {
    if (can("applications.create"))
      actions.push(
        <Button key="edit" variant="secondary" iconBefore={<Pencil className="size-4" />} onClick={open("edit")}>
          Edit application
        </Button>,
      );
    if (can("applications.create"))
      actions.push(
        <Button key="submit" iconBefore={<Send className="size-4" />} onClick={() => void run("submitApplication", [loan.id])}>
          Submit application
        </Button>,
      );
  }
  if (s === "SUBMITTED" && can("applications.review")) {
    actions.push(
      <Button key="review" iconBefore={<PlayCircle className="size-4" />} onClick={() => void run("startReview", [loan.id])}>
        Start review
      </Button>,
    );
  }
  if (s === "UNDER_REVIEW") {
    if (can("applications.approve") || can("applications.review")) {
      actions.push(
        <Button
          key="decide"
          iconBefore={<Gavel className="size-4" />}
          onClick={() => {
            setDecisionOutcome(can("applications.approve") ? "APPROVED" : "RETURNED");
            setDialog("decision");
          }}
        >
          Decision
        </Button>,
      );
    }
    if (can("bureau.check") && can("applications.review")) {
      actions.push(
        <Button
          key="bureau"
          variant="secondary"
          iconBefore={<FileSearch className="size-4" />}
          onClick={() => void run("runEligibility", [loan.id, { forceFreshBureau: true }], { success: "Fresh credit bureau report pulled and eligibility re-evaluated." })}
        >
          Run Credit Bureau Check
        </Button>,
      );
    }
    if (can("applications.review")) {
      more.push({
        label: "Re-run eligibility (reuse valid report)",
        icon: <RefreshCcw className="size-4" />,
        onSelect: () => void run("runEligibility", [loan.id, {}], { success: "Manual eligibility evaluation recorded." }),
      });
    }
    if (can("applications.eligibility.override")) more.push({ label: "Sign off eligibility", icon: <ShieldCheck className="size-4" />, onSelect: open("signoff") });
  }
  if (s === "APPROVED" && can("disbursements.execute")) {
    actions.push(
      <Button key="disburse" iconBefore={<Banknote className="size-4" />} onClick={open("disburse")}>
        Disburse
      </Button>,
    );
  }
  if (["DRAFT", "RETURNED", "SUBMITTED", "UNDER_REVIEW", "APPROVED"].includes(s) && can("loans.cancel")) {
    more.push({ label: "Cancel loan", icon: <Ban className="size-4" />, danger: true, onSelect: open("cancel") });
  }
  if (servicing) {
    if (can("repayments.post"))
      actions.push(
        <Button key="repay" iconBefore={<ReceiptText className="size-4" />} onClick={open("repay")}>
          Post repayment
        </Button>,
      );
    if (can("repayments.payoff"))
      actions.push(
        <Button key="payoff" variant="secondary" iconBefore={<HandCoins className="size-4" />} onClick={open("payoff")}>
          Payoff quote
        </Button>,
      );
    if (can("collections.manage")) more.push({ label: "Log collection / PTP", icon: <PhoneCall className="size-4" />, onSelect: open("collect") });
    if (can("waivers.request") && (pos?.penaltyOutstanding ?? 0) > 0) more.push({ label: "Request penalty waiver", icon: <Undo2 className="size-4" />, onSelect: open("waiver") });
    if (can("loans.restructure")) more.push({ label: "Restructure", icon: <CalendarClock className="size-4" />, onSelect: open("restructure") });
    if (can("loans.writeoff")) more.push({ label: "Write off", icon: <Trash2 className="size-4" />, danger: true, onSelect: open("writeoff") });
  }
  if (more.length) {
    actions.push(
      <Menu
        key="more"
        align="end"
        trigger={
          <>
            More actions <ChevronDown aria-hidden="true" className="size-4" />
          </>
        }
        triggerClassName={buttonStyles({ variant: "tertiary" })}
        items={more}
      />,
    );
  }

  const facts = [
    { label: "Product", value: loan.productName },
    { label: loan.approvedAmount ? "Approved" : "Requested", value: fmt.money(loan.approvedAmount ?? loan.requestedAmount), mono: true },
    { label: "Rate", value: `${fmt.percent(loan.terms.annualRate)} p.a.` },
    { label: "Tenure", value: `${loan.tenure} × ${fmt.lookup("repaymentFrequencies", loan.terms.frequency).toLowerCase()}` },
    ...(pos
      ? [
          { label: "Outstanding", value: fmt.money(pos.principalOutstanding), mono: true },
          { label: "Overdue", value: fmt.money(pos.overdueAmount), mono: true },
          { label: "DPD", value: String(pos.maxDpd), mono: true },
          { label: "Next due", value: pos.nextDue ? `${fmt.money(pos.nextDue.outstanding)} · ${fmt.date(pos.nextDue.dueDate)}` : "—" },
        ]
      : []),
    ...(borrower?.whatsappNumber ? [{ label: "WhatsApp", value: loanWhatsApp() }] : []),
  ];

  /** WhatsApp opens with the message for the loan's situation: returned, approved, overdue or in good standing. */
  function loanWhatsApp() {
    const values: Record<string, string> = { borrowerName: borrower?.name ?? "", loanRef: loan.ref, amount: fmt.money(loan.approvedAmount ?? loan.requestedAmount) };
    const firstOverdue = pos?.installments.find((i) => i.outstanding > 0 && i.dueDate < fmt.businessDate);
    let context = "borrower.general";
    if (s === "RETURNED") context = "application.returned";
    else if (s === "APPROVED") context = "loan.approved";
    else if (pos && isServicing(loan) && firstOverdue) {
      context = "repayment.overdue";
      Object.assign(values, { amountDue: fmt.money(pos.overdueAmount), dueDate: fmt.date(firstOverdue.dueDate), dueText: dueText(daysBetween(fmt.businessDate, firstOverdue.dueDate)) });
    } else if (pos?.nextDue && isServicing(loan)) {
      context = "loan.active";
      values.dueDate = fmt.date(pos.nextDue.dueDate);
    }
    return <WhatsAppLink number={borrower?.whatsappNumber} context={context} values={{ ...values, reason: loan.decision?.reason }} />;
  }

  const pendingRequests = db.requests.filter((r) => r.status === "PENDING" && r.entityId === loan.id);
  const preDisbursement = !loan.disbursement;
  const readiness = s === "APPROVED" ? disbursementReadiness(db, loan) : [];

  const tabs = [
    { id: "overview", label: "Overview", content: <OverviewTab loan={loan} /> },
    { id: "eligibility", label: "Eligibility & bureau", content: <EligibilityTab loan={loan} /> },
    { id: "collateral", label: "Collateral", badge: loan.collateral.length || undefined, content: <CollateralTab loan={loan} /> },
    { id: "documents", label: "Documents", badge: loan.documents.filter((d) => d.status === "PENDING").length || undefined, content: <LoanDocumentsTab loan={loan} /> },
    { id: "schedule", label: preDisbursement ? "Schedule preview" : "Schedule", content: <ScheduleTab loan={loan} /> },
    ...(!preDisbursement
      ? [
          { id: "repayments", label: "Repayments", badge: loan.repayments.length || undefined, content: <RepaymentsTab loan={loan} /> },
          { id: "statement", label: "Statement", content: <StatementTab loan={loan} /> },
          { id: "collections", label: "Collections", badge: loan.collections.length || undefined, content: <CollectionsTab loan={loan} /> },
        ]
      : []),
    ...loanExtraTabs(loan),
    { id: "audit", label: "Audit", content: <AuditTab loan={loan} /> },
  ];

  return (
    <div className="flex flex-col gap-6">
      <EntityHeader
        back={{ href: preDisbursement ? "/applications" : "/loans", label: preDisbursement ? "Applications" : "Loans" }}
        linkComponent={Link}
        eyebrow={preDisbursement ? "Loan application" : "Loan account"}
        title={
          borrower ? (
            <Link href={`/borrowers/${borrower.id}`} className="hover:underline">
              {borrower.name}
            </Link>
          ) : (
            loan.ref
          )
        }
        subtitle={`${loan.productCode} · ${fmt.lookup("loanPurposes", loan.purpose)} · created ${fmt.date(loan.createdAt)} by ${loan.createdBy}`}
        identifier={loan.ref}
        identifierLabel="Loan reference"
        status={{ status: s, tones: loanStatusTones, label: loanStatusLabels[s] }}
        facts={facts}
        actions={actions.length ? <div className="flex flex-wrap gap-2">{actions}</div> : undefined}
      />

      {pendingRequests.map((r) => (
        <Alert key={r.id} tone="info" title="Pending checker approval" action={can("approvals.view") ? <Button as={Link} href="/approvals" size="small" variant="tertiary">Open approvals</Button> : undefined}>
          {r.summary} — initiated by {r.makerName}, {fmt.dateTime(r.createdAt)}.
        </Alert>
      ))}
      {s === "REJECTED" && loan.decision && (
        <Alert tone="danger" title={`Rejected by ${loan.decision.by}`}>
          {loan.decision.reason}
        </Alert>
      )}
      {s === "RETURNED" && loan.decision && (
        <Alert tone="warning" title={`Returned for modification by ${loan.decision.by}`}>
          {loan.decision.reason}
        </Alert>
      )}
      <BureauRetryAlert loan={loan} />
      <ApprovalConditionsPanel loan={loan} />
      {readiness.length > 0 && (
        <ChecklistPanel
          title="Disbursement readiness"
          description="All checks must be satisfied before funds are released."
          items={readiness.map((c, i) => ({ id: String(i), title: c.label, description: c.detail, status: c.ok ? "met" : "pending", locked: true }))}
          action={
            can("disbursements.execute") ? (
              <Button size="small" iconBefore={<FileCheck2 className="size-4" />} onClick={open("disburse")}>
                Disburse
              </Button>
            ) : undefined
          }
        />
      )}

      <Tabs items={tabs} defaultValue={servicing && s === "DELINQUENT" ? "schedule" : "overview"} label="Loan sections" />

      {dialog === "decision" && <DecisionDialog loan={loan} open onOpenChange={(o) => !o && setDialog(null)} initial={decisionOutcome} />}
      {dialog === "signoff" && <SignOffDialog loan={loan} open onOpenChange={(o) => !o && setDialog(null)} />}
      {dialog === "disburse" && <DisburseDialog loan={loan} open onOpenChange={(o) => !o && setDialog(null)} />}
      {dialog === "cancel" && <CancelDialog loan={loan} open onOpenChange={(o) => !o && setDialog(null)} />}
      {dialog === "repay" && <RepaymentDialog loan={loan} open onOpenChange={(o) => !o && setDialog(null)} />}
      {dialog === "payoff" && <PayoffDialog loan={loan} open onOpenChange={(o) => !o && setDialog(null)} />}
      {dialog === "waiver" && <WaiverDialog loan={loan} open onOpenChange={(o) => !o && setDialog(null)} />}
      {dialog === "restructure" && <RestructureDialog loan={loan} open onOpenChange={(o) => !o && setDialog(null)} />}
      {dialog === "writeoff" && <WriteOffDialog loan={loan} open onOpenChange={(o) => !o && setDialog(null)} />}
      {dialog === "edit" && <EditApplicationDialog loan={loan} open onOpenChange={(o) => !o && setDialog(null)} />}
      {dialog === "collect" && <CollectionDialog loan={loan} open onOpenChange={(o) => !o && setDialog(null)} />}
    </div>
  );
}

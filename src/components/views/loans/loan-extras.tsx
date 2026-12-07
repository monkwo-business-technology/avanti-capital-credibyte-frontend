"use client";

import { useState, type ReactNode } from "react";
import { Undo2, Wallet } from "lucide-react";
import {
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  DescriptionList,
  KeyValueGrid,
  Stack,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@credigit/web-ui";

import { isServicing, positionOf } from "@/lib/domain/commands";
import { ruleBool, ruleText } from "@/lib/domain/rules";
import type { Loan } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, useRunStrict } from "@/lib/store/hooks";

const depositTones = { HELD: "info", REFUNDED: "success", APPLIED: "brand" } as const;

/** Extra loan tabs: security deposit and legacy-migration details (shown only when they apply). */
export function loanExtraTabs(loan: Loan): { id: string; label: string; content: ReactNode; badge?: number }[] {
  const tabs: { id: string; label: string; content: ReactNode; badge?: number }[] = [];
  if (loan.securityDeposit) tabs.push({ id: "deposit", label: "Security deposit", content: <SecurityDepositTab loan={loan} /> });
  if (loan.migration) tabs.push({ id: "migration", label: "Migration", badge: loan.migration.exceptions.length || undefined, content: <MigrationTab loan={loan} /> });
  return tabs;
}

function SecurityDepositTab({ loan }: { loan: Loan }) {
  const db = useDb();
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const run = useRunStrict();
  const [action, setAction] = useState<"REFUND" | "APPLY" | null>(null);
  const dep = loan.securityDeposit!;
  const refundAllowed = !isServicing(loan) || ruleBool(db.config, "loans.securityDeposit.refundBeforeClosure");
  return (
    <Card>
      <CardHeader
        layout="stack"
        actions={
          dep.status === "HELD" ? (
            <>
              {can("disbursements.execute") && refundAllowed && (
                <Button size="small" variant="secondary" iconBefore={<Undo2 className="size-4" />} onClick={() => setAction("REFUND")}>
                  Refund deposit
                </Button>
              )}
              {can("repayments.post") && (
                <Button size="small" variant="tertiary" iconBefore={<Wallet className="size-4" />} onClick={() => setAction("APPLY")}>
                  Apply to balance
                </Button>
              )}
            </>
          ) : undefined
        }
      >
        <CardTitle>Security deposit</CardTitle>
        <CardDescription>
          Refundable deposit held against the loan (
          {ruleText(db.config, "loans.securityDeposit.collection") === "DEDUCT_FROM_DISBURSEMENT" ? "deducted from the disbursement" : "collected separately"}).
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Stack gap="medium">
          <KeyValueGrid
            columns={3}
            items={[
              { label: "Amount", value: fmt.money(dep.amount), mono: true },
              { label: "Status", value: <StatusBadge status={dep.status} tones={depositTones} /> },
              { label: "Held since", value: fmt.date(dep.heldSince) },
            ]}
          />
          {dep.settledAt && <Alert tone="info">{`${dep.status === "REFUNDED" ? "Refunded" : "Applied"} by ${dep.settledBy} on ${fmt.dateTime(dep.settledAt)}.`}</Alert>}
          {dep.status === "HELD" && !refundAllowed && <Alert tone="info">The deposit can be refunded once the loan is closed (business rule).</Alert>}
        </Stack>
      </CardContent>
      {action && (
        <ConfirmDialog
          open
          onOpenChange={(o) => !o && setAction(null)}
          title={action === "REFUND" ? `Refund ${fmt.money(dep.amount)} to the borrower?` : `Apply ${fmt.money(dep.amount)} to the loan balance?`}
          description={action === "APPLY" ? `Then post a repayment with payment method "${fmt.lookup("paymentMethods", ruleText(db.config, "loans.securityDeposit.applyPaymentMethod"))}" and the same reference.` : undefined}
          reason="required"
          reasonDescription="Transaction reference"
          minReasonLength={1}
          confirmLabel={action === "REFUND" ? "Refund deposit" : "Apply deposit"}
          onConfirm={async (reference) => {
            await run("securityDepositAction", [loan.id, action, reference]);
            setAction(null);
          }}
        />
      )}
    </Card>
  );
}

function MigrationTab({ loan }: { loan: Loan }) {
  const db = useDb();
  const fmt = useFormat();
  const m = loan.migration!;
  const atCutover = positionOf(db, loan, m.cutoverDate);
  const now = positionOf(db, loan);
  return (
    <Stack gap="medium">
      <Card>
        <CardHeader layout="stack">
          <CardTitle>Opening position from legacy register</CardTitle>
          <CardDescription>Balances were taken over at cut-over; the original contractual schedule is kept as schedule v1 for reference.</CardDescription>
        </CardHeader>
        <CardContent>
          <DescriptionList
            columns={3}
            items={[
              { label: "Source", value: m.source },
              { label: "Register row (S/N)", value: m.sourceRow, mono: true },
              { label: "Cut-over date", value: fmt.date(m.cutoverDate) },
              { label: "Loan date as written", value: m.sourceLoanDate, mono: true },
              { label: "Register status", value: m.sourceStatus },
              { label: "Instalments paid (derived)", value: String(m.instalmentsPaid) },
              { label: "Opening interest receivable", value: fmt.money(m.openingInterestReceivable), mono: true },
              { label: "Imported by", value: `${m.importedBy} · ${fmt.dateTime(m.importedAt)}` },
            ]}
          />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Register vs system</CardTitle>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell>Figure</TableHeaderCell>
                <TableHeaderCell numeric>Register</TableHeaderCell>
                <TableHeaderCell numeric>System at cut-over</TableHeaderCell>
                <TableHeaderCell numeric>System today</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              <TableRow>
                <TableCell>Principal balance</TableCell>
                <TableCell numeric>{fmt.money(m.sourcePrincipalBalance)}</TableCell>
                <TableCell numeric>{fmt.money(atCutover?.principalOutstanding)}</TableCell>
                <TableCell numeric>{fmt.money(now?.principalOutstanding)}</TableCell>
              </TableRow>
              <TableRow>
                <TableCell>Loan balance</TableCell>
                <TableCell numeric>{fmt.money(m.sourceLoanBalance)}</TableCell>
                <TableCell numeric>{fmt.money(atCutover?.loanBalance)}</TableCell>
                <TableCell numeric>{fmt.money(now?.loanBalance)}</TableCell>
              </TableRow>
              <TableRow>
                <TableCell>Monthly interest</TableCell>
                <TableCell numeric>{fmt.money(m.sourceInterestAmount)}</TableCell>
                <TableCell numeric>—</TableCell>
                <TableCell numeric>—</TableCell>
              </TableRow>
              <TableRow>
                <TableCell>Instalment</TableCell>
                <TableCell numeric>{fmt.money(m.sourceInstalment)}</TableCell>
                <TableCell numeric>—</TableCell>
                <TableCell numeric>—</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      {m.exceptions.length === 0 ? (
        <Alert tone="success">No exceptions were found for this row.</Alert>
      ) : (
        <Stack gap="small">
          {m.exceptions.map((e, i) => (
            <Alert key={i} tone={/unpaid|differs|not a whole|below/i.test(e) ? "warning" : "info"}>
              {e}
            </Alert>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

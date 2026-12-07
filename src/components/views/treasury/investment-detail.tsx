"use client";

import Link from "next/link";
import { useState } from "react";
import { Banknote, LogOut, Repeat } from "lucide-react";
import {
  Alert,
  AuditTrail,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DescriptionList,
  EmptyState,
  EntityHeader,
  Field,
  Grid,
  Input,
  KeyValueGrid,
  Modal,
  OperationTimeline,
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
  Textarea,
} from "@credigit/web-ui";

import { addMonths } from "@/lib/domain/dates";
import { investmentMonthlyInterest, investmentPosition, liquidationQuote, tenorToMonths } from "@/lib/domain/treasury";
import type { Investment } from "@/lib/domain/types";
import type { CommandArgs, CommandName } from "@/lib/domain/registry";
import { useCurrentUser, useDb, useFormat, useRunStrict } from "@/lib/store/hooks";
import { requestSteps } from "../governance/approvals";
import { investmentStatusLabels, investmentStatusTones, officerName, tenorLabel } from "./investments-list";

function useDialogRun(onDone: () => void) {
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

export function InvestmentDetailView({ id }: { id: string }) {
  const db = useDb();
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const [payoutNo, setPayoutNo] = useState<number | null>(null);
  const [dialog, setDialog] = useState<"liquidate" | "rollover" | null>(null);
  const inv = db.investments.find((i) => i.id === id);
  if (!inv) return <EmptyState title="Investment not found" action={<Button as={Link} href="/investments">Back to investments</Button>} />;
  const investor = db.investors.find((i) => i.id === inv.investorId);
  const pos = investmentPosition(db, inv);
  const request = db.requests.find((r) => r.entityId === inv.id && r.status === "PENDING");
  const manage = can("investments.manage") && inv.status === "ACTIVE";
  const nextUnpaid = inv.payouts.find((p) => !p.paidAt);

  return (
    <div className="flex flex-col gap-6">
      <EntityHeader
        back={{ href: "/investments", label: "Investments" }}
        linkComponent={Link}
        eyebrow="Investment"
        title={investor?.name ?? inv.ref}
        identifier={inv.ref}
        status={{ status: inv.status, tones: investmentStatusTones, label: investmentStatusLabels[inv.status] }}
        facts={[
          { label: "Funding amount", value: fmt.money(inv.amount), mono: true },
          { label: "Rate", value: `${fmt.percent(inv.annualRate)} p.a.` },
          { label: "Tenor", value: tenorLabel(fmt, inv) },
          { label: "Effective", value: fmt.date(inv.effectiveDate) },
          { label: "Maturity", value: fmt.date(inv.maturityDate) },
          { label: "Interest / month", value: fmt.money(inv.monthlyInterest), mono: true },
        ]}
        actions={
          manage ? (
            <>
              <Button variant="secondary" iconBefore={<Repeat className="size-4" />} onClick={() => setDialog("rollover")}>
                Roll over
              </Button>
              <Button variant="danger" iconBefore={<LogOut className="size-4" />} onClick={() => setDialog("liquidate")}>
                Liquidate
              </Button>
            </>
          ) : undefined
        }
      />
      {request && (
        <Card>
          <CardHeader actions={<Button as={Link} href="/approvals" variant="text" size="small">Open approvals</Button>}>
            <CardTitle>Awaiting approval</CardTitle>
          </CardHeader>
          <CardContent>
            <OperationTimeline steps={requestSteps(db, request, fmt.dateTime)} />
          </CardContent>
        </Card>
      )}
      {inv.notes && <Alert tone="info" title="Notes">{inv.notes}</Alert>}
      <KeyValueGrid
        columns={4}
        items={[
          { label: "Interest accrued to date", value: fmt.money(pos.accrued), mono: true },
          { label: "Interest paid", value: fmt.money(pos.paidInterest), mono: true },
          { label: "Interest payable", value: fmt.money(pos.interestPayable), mono: true },
          { label: "Days to maturity", value: String(Math.max(0, pos.daysToMaturity)) },
        ]}
      />
      <Tabs
        items={[
          {
            id: "payouts",
            label: "Payout schedule",
            content: (
              <Card>
                <CardContent>
                  <Table>
                    <TableHead>
                      <TableRow>
                        <TableHeaderCell>#</TableHeaderCell>
                        <TableHeaderCell>Due</TableHeaderCell>
                        <TableHeaderCell numeric>Interest</TableHeaderCell>
                        <TableHeaderCell numeric>Principal</TableHeaderCell>
                        <TableHeaderCell numeric>WHT</TableHeaderCell>
                        <TableHeaderCell>Paid</TableHeaderCell>
                        <TableHeaderCell>Reference</TableHeaderCell>
                        <TableHeaderCell>{""}</TableHeaderCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {inv.payouts.map((p) => (
                        <TableRow key={p.no}>
                          <TableCell>{p.no}</TableCell>
                          <TableCell>{fmt.date(p.dueDate)}</TableCell>
                          <TableCell numeric>{fmt.money(p.interest)}</TableCell>
                          <TableCell numeric>{p.principal ? fmt.money(p.principal) : "—"}</TableCell>
                          <TableCell numeric>{p.withholdingTax ? fmt.money(p.withholdingTax) : "—"}</TableCell>
                          <TableCell>{p.paidAt ? <StatusBadge status="PAID" tones={{ PAID: "success" }} label={`Paid ${fmt.date(p.paidAt)}`} /> : p.dueDate <= fmt.businessDate ? <StatusBadge status="DUE" tones={{ DUE: "warning" }} label="Due" /> : "—"}</TableCell>
                          <TableCell>{p.reference ?? "—"}</TableCell>
                          <TableCell>
                            {manage && nextUnpaid?.no === p.no && (
                              <Button size="small" variant="tertiary" iconBefore={<Banknote className="size-4" />} onClick={() => setPayoutNo(p.no)}>
                                Record payout
                              </Button>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            ),
          },
          {
            id: "details",
            label: "Details",
            content: (
              <Card>
                <CardContent>
                  <DescriptionList
                    columns={2}
                    items={[
                      { label: "Investor", value: investor ? <Link className="text-link hover:underline" href={`/investors/${investor.id}`}>{investor.name}</Link> : "—" },
                      { label: "Investor type", value: fmt.lookup("investorTypes", investor?.type) },
                      { label: "Payout frequency", value: fmt.lookup("investmentPayoutFrequencies", inv.payoutFrequency) },
                      { label: "Account officer", value: officerName(db, inv.accountOfficerId) },
                      { label: "Booked by", value: `${inv.createdBy} · ${fmt.dateTime(inv.createdAt)}` },
                      { label: "Approved", value: inv.approvedAt ? fmt.dateTime(inv.approvedAt) : "—" },
                      { label: "Rolled over from", value: inv.rolledFromId ? <Link className="text-link hover:underline" href={`/investments/${inv.rolledFromId}`}>{db.investments.find((x) => x.id === inv.rolledFromId)?.ref}</Link> : "—" },
                      { label: "Source", value: inv.migration ? `${inv.migration.source}, row ${inv.migration.sourceRow}` : "Booked in Avanti Lending" },
                      ...(inv.liquidation
                        ? [
                            { label: "Liquidated", value: `${fmt.date(inv.liquidation.date)} by ${inv.liquidation.by}` },
                            { label: "Liquidation payout", value: fmt.money(inv.liquidation.payout), mono: true },
                            { label: "Penalty", value: fmt.money(inv.liquidation.penalty), mono: true },
                            { label: "Reason", value: inv.liquidation.reason },
                          ]
                        : []),
                    ]}
                  />
                </CardContent>
              </Card>
            ),
          },
          {
            id: "audit",
            label: "Audit",
            content: (
              <AuditTrail
                items={db.audit
                  .filter((a) => a.entityId === inv.id)
                  .sort((a, b) => b.at.localeCompare(a.at))
                  .map((a) => ({ id: a.id, actor: { name: a.actorName, role: a.actorRole }, action: a.summary, type: a.action, timestamp: a.at, note: a.reason, changes: a.changes, tone: a.outcome === "BLOCKED" ? "danger" : undefined }))}
                formatTimestamp={(t) => fmt.dateTime(String(t))}
              />
            ),
          },
        ]}
      />
      {payoutNo !== null && <PayoutDialog inv={inv} no={payoutNo} onClose={() => setPayoutNo(null)} />}
      {dialog === "liquidate" && <LiquidateDialog inv={inv} onClose={() => setDialog(null)} />}
      {dialog === "rollover" && <RolloverDialog inv={inv} onClose={() => setDialog(null)} />}
    </div>
  );
}

function PayoutDialog({ inv, no, onClose }: { inv: Investment; no: number; onClose: () => void }) {
  const fmt = useFormat();
  const { exec, errorAlert } = useDialogRun(onClose);
  const p = inv.payouts.find((x) => x.no === no)!;
  const [date, setDate] = useState(p.dueDate <= fmt.businessDate ? p.dueDate : fmt.businessDate);
  const [reference, setReference] = useState("");
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Record payout #${no}`}
      description={`Interest ${fmt.money(p.interest)}${p.principal ? ` + principal ${fmt.money(p.principal)}` : ""}, due ${fmt.date(p.dueDate)}`}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton onClick={() => void exec("recordInvestmentPayout", [inv.id, no, { date, reference }])}>Record payout</SubmitButton>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {errorAlert}
        <Field label="Payment date" required>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        <Field label="Payment reference" required>
          <Input value={reference} onChange={(e) => setReference(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function LiquidateDialog({ inv, onClose }: { inv: Investment; onClose: () => void }) {
  const db = useDb();
  const fmt = useFormat();
  const { exec, errorAlert } = useDialogRun(onClose);
  const [date, setDate] = useState(fmt.businessDate);
  const [code, setCode] = useState("");
  const [notes, setNotes] = useState("");
  const quote = date ? liquidationQuote(db, inv, date) : null;
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Liquidate ${inv.ref}`}
      description="Early liquidation follows the investment liquidation approval workflow when it is enabled."
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton variant="danger" onClick={() => void exec("liquidateInvestment", [inv.id, { date, reason: [code ? fmt.lookup("liquidationReasons", code) : "", notes.trim()].filter(Boolean).join(" — ") }])}>
            Liquidate
          </SubmitButton>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {errorAlert}
        <Field label="Liquidation date" required>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
        </Field>
        {quote && (
          <KeyValueGrid
            columns={3}
            items={[
              { label: "Principal", value: fmt.money(quote.principal), mono: true },
              { label: "Accrued interest", value: fmt.money(quote.accruedInterest), mono: true },
              { label: "Interest already paid", value: fmt.money(quote.interestPaid), mono: true },
              { label: "Penalty", value: fmt.money(quote.penalty), mono: true },
              { label: "Payout", value: fmt.money(quote.payout), mono: true },
            ]}
          />
        )}
        <Field label="Reason" required>
          <Select value={code} onChange={(e) => setCode(e.target.value)} placeholder="Select a reason" options={fmt.options("liquidationReasons")} />
        </Field>
        <Field label="Notes" optional>
          <Textarea value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function RolloverDialog({ inv, onClose }: { inv: Investment; onClose: () => void }) {
  const db = useDb();
  const fmt = useFormat();
  const { exec, errorAlert } = useDialogRun(onClose);
  const [value, setValue] = useState(String(inv.tenor.value));
  const [unit, setUnit] = useState(inv.tenor.unit);
  const [rate, setRate] = useState(String(inv.annualRate));
  const [capitalize, setCapitalize] = useState(false);
  const pos = investmentPosition(db, inv, inv.maturityDate);
  const amount = inv.amount + (capitalize ? pos.interestPayable : 0);
  let preview: { maturity: string; monthly: number } | null = null;
  try {
    const months = tenorToMonths(db.config, { value: Number(value) || 0, unit });
    if (months > 0 && Number(rate) > 0) preview = { maturity: addMonths(inv.maturityDate, months), monthly: investmentMonthlyInterest(db.config, amount, Number(rate)) };
  } catch {
    preview = null;
  }
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Roll over ${inv.ref}`}
      description={`New investment starts on the maturity date (${fmt.date(inv.maturityDate)}).`}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton onClick={() => void exec("rolloverInvestment", [inv.id, { tenor: { value: Number(value) || 0, unit }, annualRate: Number(rate) || 0, capitalizeInterest: capitalize }])}>Roll over</SubmitButton>
        </>
      }
    >
      <Stack gap="medium">
        {errorAlert}
        <Grid columns={{ base: 1, md: 3 }} gap="medium">
          <Field label="Tenor" required>
            <Input type="number" min={1} value={value} onChange={(e) => setValue(e.target.value)} />
          </Field>
          <Field label="Unit" required>
            <Select value={unit} onChange={(e) => setUnit(e.target.value)} options={fmt.options("tenorUnits")} />
          </Field>
          <Field label="Rate (p.a.)" required>
            <Input inputMode="decimal" suffix="%" value={rate} onChange={(e) => setRate(e.target.value)} />
          </Field>
        </Grid>
        <Switch checked={capitalize} onCheckedChange={setCapitalize} label="Capitalise unpaid interest" description={`Adds ${fmt.money(pos.interestPayable)} of unpaid interest to the new principal.`} />
        {preview && (
          <DescriptionList
            columns={3}
            items={[
              { label: "New principal", value: fmt.money(amount), mono: true },
              { label: "New maturity", value: fmt.date(preview.maturity) },
              { label: "Interest / month", value: fmt.money(preview.monthly), mono: true },
            ]}
          />
        )}
      </Stack>
    </Modal>
  );
}

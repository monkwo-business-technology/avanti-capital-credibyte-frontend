"use client";

import { useMemo, useState, type ReactNode } from "react";
import { Download, FileSpreadsheet, Printer } from "lucide-react";
import {
  Accordion,
  AccordionItem,
  Alert,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  exportCsv,
  Field,
  Grid,
  Input,
  ModuleHeader,
  StackedBarChart,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@credigit/web-ui";

import { addMonths } from "@/lib/domain/dates";
import { financialPosition, incomeStatement } from "@/lib/domain/treasury";
import type { Db } from "@/lib/domain/types";
import { useDb, useFormat } from "@/lib/store/hooks";

/** Default period: the latest period with finance entries, else the month before the business date. */
function defaultPeriod(db: Db): string {
  const periods = db.financeEntries.filter((e) => !e.reversed).map((e) => e.period).sort();
  return periods.at(-1) ?? addMonths(`${db.config.settings.businessDate.slice(0, 7)}-01`, -1).slice(0, 7);
}

type Line = { label: ReactNode; inner?: string; outer?: string; strong?: boolean; indent?: boolean };

function StatementTable({ lines, ariaLabel, currency }: { lines: Line[]; ariaLabel: string; currency: string }) {
  return (
    <Table aria-label={ariaLabel}>
      <TableHead>
        <TableRow>
          <TableHeaderCell>{""}</TableHeaderCell>
          <TableHeaderCell numeric className="hidden sm:table-cell">
            {currency}
          </TableHeaderCell>
          <TableHeaderCell numeric>{currency}</TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {lines.map((l, i) => (
          <TableRow key={i}>
            <TableCell className={l.strong ? "font-bold text-fg" : l.indent ? "pl-4 sm:pl-8" : undefined}>{l.label}</TableCell>
            {/* Phones show one amount column: line amounts move into it. */}
            <TableCell numeric className="hidden whitespace-nowrap sm:table-cell">
              {l.inner ?? ""}
            </TableCell>
            <TableCell numeric className={`whitespace-nowrap ${l.strong ? "font-bold text-fg" : ""}`}>
              {l.outer ?? ""}
              {l.inner && !l.outer ? <span className="sm:hidden">{l.inner}</span> : null}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export function FinancialStatementsView() {
  const db = useDb();
  const fmt = useFormat();
  const [period, setPeriod] = useState(() => defaultPeriod(db));
  const valid = /^\d{4}-\d{2}$/.test(period);
  const is = useMemo(() => (valid ? incomeStatement(db, period) : null), [db, period, valid]);
  const fp = useMemo(() => (valid ? financialPosition(db, period) : null), [db, period, valid]);
  const m = fmt.money;
  const monthLabel = valid ? new Date(`${period}-01T00:00:00Z`).toLocaleDateString(db.config.settings.locale, { month: "long", year: "numeric", timeZone: "UTC" }) : "";
  const basisLabel = (b: string) => db.config.rules.find((r) => r.key === "finance.loanProvision.basis")?.options?.find((o) => o.value === b)?.label ?? b;

  const incomeLines: Line[] = is
    ? [
        { label: "Gross revenue", outer: m(is.grossRevenue), strong: true },
        ...(is.feeIncome || is.penaltyIncome
          ? [
              { label: "Interest income", inner: m(is.interestIncome), indent: true },
              ...(is.feeIncome ? [{ label: "Fee income", inner: m(is.feeIncome), indent: true }] : []),
              ...(is.penaltyIncome ? [{ label: "Penalty income", inner: m(is.penaltyIncome), indent: true }] : []),
            ]
          : []),
        { label: "Investment cost", outer: m(is.investmentCost) },
        { label: "Net revenue", outer: m(is.netRevenue), strong: true },
        ...is.otherIncome.map((l) => ({ label: l.label, outer: m(l.amount) })),
        { label: "Gross income", outer: m(is.grossIncome), strong: true },
        ...is.expenses.map((l) => ({ label: l.label, inner: m(l.amount), indent: true })),
        { label: `Provision for loan (${fmt.percent(is.provision.rate)} of ${basisLabel(is.provision.basis).toLowerCase()})`, inner: m(is.provision.amount), indent: true },
        { label: "Total expenses", outer: m(is.totalExpenses), strong: true },
        { label: "Net income", outer: m(is.netIncome), strong: true },
        { label: `Tax provision (${fmt.percent(is.tax.rate)})`, outer: m(is.tax.amount) },
        { label: "Net income after tax", outer: m(is.netIncomeAfterTax), strong: true },
      ]
    : [];

  const assetLines: Line[] = fp
    ? [
        { label: "CURRENT ASSETS", strong: true },
        { label: `Bank balance${fp.bankBalancePeriod && fp.bankBalancePeriod !== period ? ` (as recorded for ${fp.bankBalancePeriod})` : ""}`, inner: m(fp.bankBalance), indent: true },
        { label: "Loans & advances", inner: m(fp.loansAndAdvances), indent: true },
        { label: "Placements", inner: m(fp.placements), indent: true },
        { label: "Total current assets", outer: m(fp.totalCurrentAssets), strong: true },
        { label: `FIXED ASSETS (${fp.fixedAssetsPresentation === "COST" ? "at cost" : "net book value"})`, strong: true },
        ...fp.fixedAssets.map((a) => ({ label: a.name, inner: m(a.amount), indent: true })),
        { label: "Total fixed assets", outer: m(fp.totalFixedAssets), strong: true },
        { label: "TOTAL BUSINESS ASSETS", outer: m(fp.totalAssets), strong: true },
      ]
    : [];
  const fundingLines: Line[] = fp
    ? [
        { label: "INVESTMENT & CAPITAL", strong: true },
        { label: "Investment", inner: m(fp.investments), indent: true },
        { label: "Security deposit", inner: m(fp.securityDeposits), indent: true },
        { label: "Capital", inner: m(fp.capital), indent: true },
        { label: "TOTAL", outer: m(fp.totalFundingAndCapital), strong: true },
      ]
    : [];

  const exportStatements = () => {
    if (!is || !fp) return;
    type R = { section: string; line: string; amount: number };
    const rows: R[] = [];
    const push = (section: string, line: string, minor: number) => rows.push({ section, line, amount: fmt.major(minor) });
    push("Income", "Gross revenue", is.grossRevenue);
    push("Income", "Investment cost", is.investmentCost);
    push("Income", "Net revenue", is.netRevenue);
    is.otherIncome.forEach((l) => push("Income", l.label, l.amount));
    push("Income", "Gross income", is.grossIncome);
    is.expenses.forEach((l) => push("Expenses", l.label, l.amount));
    push("Expenses", "Provision for loan", is.provision.amount);
    push("Expenses", "Total expenses", is.totalExpenses);
    push("Income", "Net income", is.netIncome);
    push("Income", "Tax provision", is.tax.amount);
    push("Income", "Net income after tax", is.netIncomeAfterTax);
    push("Assets", "Bank balance", fp.bankBalance);
    push("Assets", "Loans & advances", fp.loansAndAdvances);
    push("Assets", "Placements", fp.placements);
    push("Assets", "Total current assets", fp.totalCurrentAssets);
    fp.fixedAssets.forEach((a) => push("Assets", a.name, a.amount));
    push("Assets", "Total fixed assets", fp.totalFixedAssets);
    push("Assets", "Total business assets", fp.totalAssets);
    push("Funding", "Investment", fp.investments);
    push("Funding", "Security deposit", fp.securityDeposits);
    push("Funding", "Capital", fp.capital);
    exportCsv<R>(
      [
        { id: "section", header: "Section", accessor: "section" },
        { id: "line", header: "Line", accessor: "line" },
        { id: "amount", header: `Amount (${fmt.currencyCode})`, accessor: "amount" },
      ],
      rows,
      `financial-statements-${period}.csv`,
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<FileSpreadsheet className="size-6" />}
        eyebrow="Finance"
        title="Financial statements"
        description={`${db.config.settings.institutionName} — statement of comprehensive income and statement of financial position, computed from the loan and investment ledgers and recorded entries.`}
        actions={
          <div className="flex flex-wrap items-end gap-2 print:hidden">
            <Field label="Period">
              <Input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} />
            </Field>
            <Button variant="tertiary" iconBefore={<Download className="size-4" />} onClick={exportStatements}>
              Export CSV
            </Button>
            <Button variant="secondary" iconBefore={<Printer className="size-4" />} onClick={() => window.print()}>
              Print
            </Button>
          </div>
        }
      />
      {!is || !fp ? (
        <Alert tone="warning">Choose a period (YYYY-MM).</Alert>
      ) : (
        <>
          <Grid columns={{ base: 1, xl: 2 }} gap="medium">
            <Card>
              <CardHeader layout="stack">
                <CardTitle>Statement of Comprehensive Income</CardTitle>
                <CardDescription>For the month of {monthLabel}</CardDescription>
              </CardHeader>
              <CardContent>
                <StatementTable lines={incomeLines} ariaLabel="Statement of comprehensive income" currency={fmt.currencySymbol} />
              </CardContent>
            </Card>
            <Card>
              <CardHeader layout="stack">
                <CardTitle>Statement of Financial Position</CardTitle>
                <CardDescription>As at {fmt.date(fp.asOf)}</CardDescription>
              </CardHeader>
              <CardContent>
                <StatementTable lines={assetLines} ariaLabel="Assets" currency={fmt.currencySymbol} />
                <div className="mt-6">
                  <StatementTable lines={fundingLines} ariaLabel="Investment and capital" currency={fmt.currencySymbol} />
                </div>
                <p className="mt-3 text-sm text-fg-muted">Capital is presented as the balancing figure: total business assets less investor funding and security deposits held.</p>
              </CardContent>
            </Card>
          </Grid>

          <Card className="print:hidden">
            <CardHeader>
              <CardTitle>Revenue and costs</CardTitle>
            </CardHeader>
            <CardContent>
              <StackedBarChart
                mode="grouped"
                categories={["Gross revenue", "Investment cost", "Expenses incl. provision", "Tax", "Net income after tax"]}
                series={[{ name: monthLabel, values: [is.grossRevenue, is.investmentCost, is.totalExpenses, is.tax.amount, is.netIncomeAfterTax].map(fmt.major), tone: "brand" }]}
                valueFormatter={(v) => fmt.compact(fmt.toMinor(v))}
                height={220}
                label="Revenue and costs for the period"
              />
            </CardContent>
          </Card>

          <Card className="print:hidden">
            <CardHeader>
              <CardTitle>Drill-down</CardTitle>
            </CardHeader>
            <CardContent>
              <Accordion type="multiple">
                <AccordionItem value="loans" title={`Loan interest by loan (${is.loanBreakdown.length}) — ${m(is.interestIncome)}`}>
                  <BreakdownTable rows={is.loanBreakdown.map((l) => ({ key: l.loanId, label: `${l.ref} · ${l.borrower}`, amount: l.amount, href: `/loans/${l.loanId}` }))} />
                </AccordionItem>
                <AccordionItem value="investments" title={`Investment cost by investment (${is.investmentBreakdown.length}) — ${m(is.investmentCost)}`}>
                  <BreakdownTable rows={is.investmentBreakdown.map((l) => ({ key: l.investmentId, label: `${l.ref} · ${l.investor}`, amount: l.amount, href: `/investments/${l.investmentId}` }))} />
                </AccordionItem>
                <AccordionItem value="entries" title="Recorded income and expense entries">
                  <BreakdownTable rows={[...is.otherIncome, ...is.expenses].flatMap((l) => (l.detail ?? []).map((d, i) => ({ key: `${l.key}_${i}`, label: `${l.label} — ${d.label}`, amount: d.amount })))} />
                </AccordionItem>
              </Accordion>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function BreakdownTable({ rows }: { rows: { key: string; label: string; amount: number; href?: string }[] }) {
  const fmt = useFormat();
  if (rows.length === 0) return <p className="text-fg-muted">Nothing in this period.</p>;
  return (
    <Table>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.key}>
            <TableCell>{r.href ? <a className="text-link hover:underline" href={r.href}>{r.label}</a> : r.label}</TableCell>
            <TableCell numeric>{fmt.money(r.amount)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

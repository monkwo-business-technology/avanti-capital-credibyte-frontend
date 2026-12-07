"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import { AlertTriangle, Banknote, Landmark, PiggyBank, Table2, Wallet } from "lucide-react";
import {
  Badge,
  Card,
  CardContent,
  DataTable,
  Field,
  Grid,
  Input,
  ModuleHeader,
  StatCard,
  StatusBadge,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tooltip,
  type DataTableColumn,
} from "@credigit/web-ui";

import { loanRegister, type LoanRegisterRow } from "@/lib/domain/treasury";
import { useDb, useFormat } from "@/lib/store/hooks";
import { loanStatusLabels, loanStatusTones } from "@/lib/ui/status";

/** The lender's loan portfolio register (same columns as the customer's working sheet), computed from the ledger. */
export function LoanRegisterView() {
  const db = useDb();
  const fmt = useFormat();
  const [asOf, setAsOf] = useState(fmt.businessDate);
  const rows = useMemo(() => loanRegister(db, asOf || fmt.businessDate), [db, asOf, fmt.businessDate]);
  const total = (k: keyof LoanRegisterRow) => rows.reduce((a, r) => a + (r[k] as number), 0);
  const pct = (v: number) => `${Number(v.toFixed(4))}%`;

  const columns: DataTableColumn<LoanRegisterRow>[] = [
    { id: "sn", header: "S/N", accessor: "sn", width: 56, sortValue: (r) => Number(r.sn) || 0 },
    {
      id: "name",
      header: "Name",
      accessor: "name",
      cell: (r) => (
        <span className="flex items-center gap-2">
          <span className="font-semibold text-fg">{r.name}</span>
          {r.exceptions > 0 && (
            <Link href="/admin/migration" aria-label={`${r.exceptions} migration exception(s)`}>
              <Badge tone="warning">{r.exceptions}</Badge>
            </Link>
          )}
        </span>
      ),
    },
    { id: "loanAmount", header: "Loan amount", accessor: "loanAmount", numeric: true, cell: (r) => fmt.money(r.loanAmount), csv: (r) => fmt.major(r.loanAmount) },
    { id: "loanDate", header: "Loan date", accessor: "loanDate", cell: (r) => fmt.date(r.loanDate) },
    { id: "tenor", header: "Loan maturity", accessor: "tenorMonths", cell: (r) => `${r.tenorMonths} months` },
    {
      id: "rate",
      header: "Interest rate",
      accessor: "monthlyRate",
      numeric: true,
      cell: (r) => (
        <Tooltip content={`${pct(r.monthlyRate * 12)} per annum`}>
          <span>{pct(r.monthlyRate)} / month</span>
        </Tooltip>
      ),
      csv: (r) => r.monthlyRate,
    },
    { id: "interest", header: "Interest amount", accessor: "interestAmount", numeric: true, cell: (r) => fmt.money(r.interestAmount), csv: (r) => fmt.major(r.interestAmount) },
    { id: "maturity", header: "Maturity date", accessor: "maturityDate", cell: (r) => fmt.date(r.maturityDate) },
    { id: "instalment", header: "Instalment", accessor: "instalment", numeric: true, cell: (r) => fmt.money(r.instalment), csv: (r) => fmt.major(r.instalment) },
    {
      id: "status",
      header: "Status",
      accessor: "status",
      cell: (r) => <StatusBadge status={r.status} tones={loanStatusTones} label={loanStatusLabels[r.status]} />,
    },
    { id: "principal", header: "Principal balance", accessor: "principalBalance", numeric: true, cell: (r) => fmt.money(r.principalBalance), csv: (r) => fmt.major(r.principalBalance) },
    { id: "phone", header: "Phone no", accessor: "phone" },
    { id: "balance", header: "Loan balance", accessor: "loanBalance", numeric: true, cell: (r) => fmt.money(r.loanBalance), csv: (r) => fmt.major(r.loanBalance) },
    { id: "deposit", header: "Security deposit", accessor: "securityDeposit", numeric: true, cell: (r) => fmt.money(r.securityDeposit), csv: (r) => fmt.major(r.securityDeposit) },
    { id: "officer", header: "Account officer", accessor: (r) => r.accountOfficer ?? "—" },
  ];

  const arrears = rows.filter((r) => r.overdue > 0);

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<Table2 className="size-6" />}
        eyebrow="Lending"
        title="Loan portfolio register"
        description="Every disbursed loan with its terms, instalment, balances, security deposit and account officer — computed from the loan ledger as at the selected date."
        actions={
          <Field label="As at">
            <Input type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} />
          </Field>
        }
      />

      <Grid columns={{ base: 1, sm: 2, xl: 3 }} gap="medium">
        <StatCard label="Portfolio (loan amount)" value={fmt.compact(total("loanAmount"))} hint={`${rows.length} loans`} icon={<Banknote className="size-5" />} />
        <StatCard label="Interest per month" value={fmt.compact(total("interestAmount"))} icon={<PiggyBank className="size-5" />} tone="success" />
        <StatCard label="Principal outstanding" value={fmt.compact(total("principalBalance"))} icon={<Landmark className="size-5" />} tone="accent" />
        <StatCard label="Loan balance" value={fmt.compact(total("loanBalance"))} hint="Principal plus interest, fees and penalties due" icon={<Wallet className="size-5" />} />
        <StatCard label="Security deposits held" value={fmt.compact(total("securityDeposit"))} icon={<Wallet className="size-5" />} tone="info" />
        <StatCard label="Loans with arrears" value={String(arrears.length)} hint={fmt.money(arrears.reduce((a, r) => a + r.overdue, 0)) + " overdue"} icon={<AlertTriangle className="size-5" />} tone={arrears.length ? "warning" : "success"} />
      </Grid>

      <DataTable
        label="Loan portfolio register"
        columns={columns}
        data={rows}
        getRowId={(r) => r.loanId}
        getRowHref={(r) => `/loans/${r.loanId}`}
        linkComponent={Link}
        searchable
        searchPlaceholder="Search name, phone or officer…"
        filters={[
          { id: "officer", label: "Account officer", columnId: "officer" },
          { id: "status", label: "Status", columnId: "status" },
        ]}
        defaultSort={{ id: "sn", direction: "asc" }}
        paginate={false}
        stickyHeader
        exportFilename={`loan-register-${asOf}.csv`}
      />

      <Card>
        <CardContent>
          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell>Totals ({rows.length} loans)</TableHeaderCell>
                <TableHeaderCell numeric>Loan amount</TableHeaderCell>
                <TableHeaderCell numeric>Interest amount</TableHeaderCell>
                <TableHeaderCell numeric>Instalment</TableHeaderCell>
                <TableHeaderCell numeric>Principal balance</TableHeaderCell>
                <TableHeaderCell numeric>Loan balance</TableHeaderCell>
                <TableHeaderCell numeric>Security deposit</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              <TableRow>
                <TableCell className="font-bold">Total</TableCell>
                <TableCell numeric className="font-bold">{fmt.money(total("loanAmount"))}</TableCell>
                <TableCell numeric className="font-bold">{fmt.money(total("interestAmount"))}</TableCell>
                <TableCell numeric className="font-bold">{fmt.money(total("instalment"))}</TableCell>
                <TableCell numeric className="font-bold">{fmt.money(total("principalBalance"))}</TableCell>
                <TableCell numeric className="font-bold">{fmt.money(total("loanBalance"))}</TableCell>
                <TableCell numeric className="font-bold">{fmt.money(total("securityDeposit"))}</TableCell>
              </TableRow>
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}

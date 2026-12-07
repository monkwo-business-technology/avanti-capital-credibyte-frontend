"use client";

import { StatusBadge, Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow } from "@credigit/web-ui";

import type { InstallmentState } from "@/lib/domain/ledger";
import type { InstallmentPlan } from "@/lib/domain/types";
import { useFormat } from "@/lib/store/hooks";
import { installmentTones } from "@/lib/ui/status";

const sum = <T,>(rows: T[], f: (r: T) => number) => rows.reduce((a, r) => a + f(r), 0);

/** Preview / planned schedule (no payments). */
export function ScheduleTable({ installments }: { installments: InstallmentPlan[] }) {
  const fmt = useFormat();
  return (
    <div className="overflow-x-auto">
      <Table striped>
        <TableHead>
          <TableRow>
            <TableHeaderCell numeric>#</TableHeaderCell>
            <TableHeaderCell>Due date</TableHeaderCell>
            <TableHeaderCell numeric>Opening</TableHeaderCell>
            <TableHeaderCell numeric>Principal</TableHeaderCell>
            <TableHeaderCell numeric>Interest</TableHeaderCell>
            <TableHeaderCell numeric>Fee</TableHeaderCell>
            <TableHeaderCell numeric>Installment</TableHeaderCell>
            <TableHeaderCell numeric>Closing</TableHeaderCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {installments.map((i) => (
            <TableRow key={i.no}>
              <TableCell numeric>{i.no}</TableCell>
              <TableCell>{fmt.date(i.dueDate)}</TableCell>
              <TableCell numeric>{fmt.money(i.openingBalance)}</TableCell>
              <TableCell numeric>{fmt.money(i.principal)}</TableCell>
              <TableCell numeric>{fmt.money(i.interest)}</TableCell>
              <TableCell numeric>{fmt.money(i.fee)}</TableCell>
              <TableCell numeric>{fmt.money(i.principal + i.interest + i.fee)}</TableCell>
              <TableCell numeric>{fmt.money(i.closingBalance)}</TableCell>
            </TableRow>
          ))}
          <TableRow>
            <TableCell />
            <TableCell>
              <strong>Total</strong>
            </TableCell>
            <TableCell />
            <TableCell numeric>
              <strong>{fmt.money(sum(installments, (i) => i.principal))}</strong>
            </TableCell>
            <TableCell numeric>
              <strong>{fmt.money(sum(installments, (i) => i.interest))}</strong>
            </TableCell>
            <TableCell numeric>
              <strong>{fmt.money(sum(installments, (i) => i.fee))}</strong>
            </TableCell>
            <TableCell numeric>
              <strong>{fmt.money(sum(installments, (i) => i.principal + i.interest + i.fee))}</strong>
            </TableCell>
            <TableCell />
          </TableRow>
        </TableBody>
      </Table>
    </div>
  );
}

/** Servicing schedule with paid / outstanding amounts and status. */
export function InstallmentStateTable({ installments }: { installments: InstallmentState[] }) {
  const fmt = useFormat();
  return (
    <div className="overflow-x-auto">
      <Table striped>
        <TableHead>
          <TableRow>
            <TableHeaderCell numeric>#</TableHeaderCell>
            <TableHeaderCell>Due date</TableHeaderCell>
            <TableHeaderCell numeric>Principal</TableHeaderCell>
            <TableHeaderCell numeric>Interest</TableHeaderCell>
            <TableHeaderCell numeric>Fee</TableHeaderCell>
            <TableHeaderCell numeric>Penalty</TableHeaderCell>
            <TableHeaderCell numeric>Total due</TableHeaderCell>
            <TableHeaderCell numeric>Paid</TableHeaderCell>
            <TableHeaderCell numeric>Outstanding</TableHeaderCell>
            <TableHeaderCell>Status</TableHeaderCell>
            <TableHeaderCell numeric>DPD</TableHeaderCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {installments.map((i) => (
            <TableRow key={i.no}>
              {/* Installment 0 on a migrated loan carries the opening interest receivable taken over at cut-over. */}
              <TableCell numeric>{i.no === 0 ? <span className="whitespace-nowrap text-xs font-semibold">Opening</span> : i.no}</TableCell>
              <TableCell>{fmt.date(i.dueDate)}</TableCell>
              <TableCell numeric>{fmt.money(i.principal)}</TableCell>
              <TableCell numeric>
                {fmt.money(i.interest - i.interestWaived)}
                {i.interestWaived > 0 && <span className="block text-xs text-fg-subtle">{fmt.money(i.interestWaived)} waived</span>}
              </TableCell>
              <TableCell numeric>{fmt.money(i.fee - i.feeWaived)}</TableCell>
              <TableCell numeric>
                {i.penalty > 0 ? fmt.money(i.penalty - i.penaltyWaived) : "—"}
                {i.penaltyWaived > 0 && <span className="block text-xs text-fg-subtle">{fmt.money(i.penaltyWaived)} waived</span>}
              </TableCell>
              <TableCell numeric>{fmt.money(i.totalDue)}</TableCell>
              <TableCell numeric>{fmt.money(i.totalPaid)}</TableCell>
              <TableCell numeric>{fmt.money(i.outstanding)}</TableCell>
              <TableCell>
                <StatusBadge status={i.status} tones={installmentTones} />
              </TableCell>
              <TableCell numeric>{i.dpd || "—"}</TableCell>
            </TableRow>
          ))}
          <TableRow>
            <TableCell />
            <TableCell>
              <strong>Total</strong>
            </TableCell>
            <TableCell numeric>
              <strong>{fmt.money(sum(installments, (i) => i.principal))}</strong>
            </TableCell>
            <TableCell numeric>
              <strong>{fmt.money(sum(installments, (i) => i.interest - i.interestWaived))}</strong>
            </TableCell>
            <TableCell numeric>
              <strong>{fmt.money(sum(installments, (i) => i.fee - i.feeWaived))}</strong>
            </TableCell>
            <TableCell numeric>
              <strong>{fmt.money(sum(installments, (i) => i.penalty - i.penaltyWaived))}</strong>
            </TableCell>
            <TableCell numeric>
              <strong>{fmt.money(sum(installments, (i) => i.totalDue))}</strong>
            </TableCell>
            <TableCell numeric>
              <strong>{fmt.money(sum(installments, (i) => i.totalPaid))}</strong>
            </TableCell>
            <TableCell numeric>
              <strong>{fmt.money(sum(installments, (i) => i.outstanding))}</strong>
            </TableCell>
            <TableCell />
            <TableCell />
          </TableRow>
        </TableBody>
      </Table>
    </div>
  );
}

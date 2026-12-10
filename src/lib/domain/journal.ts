/**
 * Loan ledger (PRD 5.1.1, 6, 7.2.2): balanced double-entry journal entries posted on disbursement, penalty
 * assessment, repayment, reversal, penalty waiver and write-off. Account codes come from the ledgerAccounts lookup
 * (chart of accounts), whose meta.role binds each posting role to an account — no account is hardcoded.
 * Interest and fees are recognised on receipt; penalties when assessed. Migrated loans open with an opening-balance
 * entry at cut-over; payments re-allocated by later postings get adjustment entries, so per loan the receivable and
 * deposit accounts always equal the derived balances. The finance statements (treasury.ts) are not derived from it.
 */
import { DomainError, newId, type Ctx } from "./commands";
import type { Allocation, Config, IsoDate, JournalEntry, JournalLine, Loan, Minor } from "./types";

export type LedgerRole =
  | "CASH"
  | "LOANS_RECEIVABLE"
  | "PENALTY_RECEIVABLE"
  | "ADVANCE_CREDIT"
  | "SECURITY_DEPOSIT"
  | "FEE_INCOME"
  | "INTEREST_INCOME"
  | "PENALTY_INCOME"
  | "WRITE_OFF_EXPENSE"
  | "PENALTY_WAIVER_EXPENSE"
  | "MIGRATION_EQUITY";

/** Account code configured for a posting role (active ledgerAccounts item with meta.role). */
export function accountFor(config: Config, role: LedgerRole): string {
  const account = (config.lookups.ledgerAccounts ?? []).find((a) => a.status === "ACTIVE" && a.meta?.role === role);
  if (!account) throw new DomainError(`No active ledger account is configured for "${role}" (Configuration → Ledger accounts).`);
  return account.code;
}

type Leg = { role: LedgerRole; debit?: Minor; credit?: Minor };

/** Posts a balanced journal entry on the loan; zero legs are dropped, and an unbalanced entry is refused. */
export function postJournal(ctx: Ctx, loan: Loan, entry: { date: IsoDate; type: JournalEntry["type"]; reference?: string; memo: string; legs: Leg[] }): JournalEntry | undefined {
  const lines: JournalLine[] = entry.legs
    .map((l) => ({ account: accountFor(ctx.db.config, l.role), debit: l.debit ?? 0, credit: l.credit ?? 0 }))
    .filter((l) => l.debit !== 0 || l.credit !== 0);
  if (!lines.length) return undefined;
  const debits = lines.reduce((a, l) => a + l.debit, 0);
  const credits = lines.reduce((a, l) => a + l.credit, 0);
  if (debits !== credits) throw new DomainError(`Unbalanced journal entry (${entry.type}): debits ${debits} ≠ credits ${credits}.`);
  const posted: JournalEntry = { id: newId(ctx.db, "jnl"), date: entry.date, type: entry.type, reference: entry.reference, memo: entry.memo, lines, postedBy: ctx.actor.name, postedAt: ctx.now };
  (loan.journal ??= []).push(posted);
  return posted;
}

/**
 * Disbursement: principal receivable against cash released, upfront fees and the security deposit held — deducted
 * from the disbursement, or (`depositReceived`) collected from the borrower separately.
 */
export function postDisbursementJournal(ctx: Ctx, loan: Loan, d: { date: IsoDate; reference: string; gross: Minor; fees: Minor; deposit: Minor; net: Minor; depositReceived?: Minor }) {
  postJournal(ctx, loan, {
    date: d.date,
    type: "DISBURSEMENT",
    reference: d.reference,
    memo: `Disbursement of ${loan.ref}`,
    legs: [
      { role: "LOANS_RECEIVABLE", debit: d.gross },
      { role: "CASH", debit: d.depositReceived ?? 0 },
      { role: "CASH", credit: d.net },
      { role: "FEE_INCOME", credit: d.fees },
      { role: "SECURITY_DEPOSIT", credit: d.deposit + (d.depositReceived ?? 0) },
    ],
  });
}

/** Repayment: cash (or the held security deposit) against the allocation of the payment. */
export function postRepaymentJournal(ctx: Ctx, loan: Loan, r: { date: IsoDate; reference: string; amount: Minor; fromDeposit: boolean; allocation: Allocation }) {
  const a = r.allocation;
  postJournal(ctx, loan, {
    date: r.date,
    type: "REPAYMENT",
    reference: r.reference,
    memo: `Repayment ${r.reference} on ${loan.ref}`,
    legs: [
      { role: r.fromDeposit ? "SECURITY_DEPOSIT" : "CASH", debit: r.amount },
      { role: "LOANS_RECEIVABLE", credit: a.principal },
      { role: "INTEREST_INCOME", credit: a.interest },
      { role: "FEE_INCOME", credit: a.fee },
      { role: "PENALTY_RECEIVABLE", credit: a.penalty },
      { role: "ADVANCE_CREDIT", credit: a.advance },
    ],
  });
}

/** Net (debit − credit) per account over the entries of one repayment (original posting plus allocation adjustments). */
function repaymentNet(loan: Loan, reference: string): Map<string, Minor> {
  const net = new Map<string, Minor>();
  for (const j of loan.journal ?? []) {
    if (j.reference !== reference || (j.type !== "REPAYMENT" && j.type !== "ALLOCATION_ADJUSTMENT")) continue;
    for (const l of j.lines) net.set(l.account, (net.get(l.account) ?? 0) + l.debit - l.credit);
  }
  return net;
}

/** Reversal: the exact mirror of everything posted for the repayment (its entry and any allocation adjustments). */
export function postReversalJournal(ctx: Ctx, loan: Loan, reference: string, date: IsoDate, reason: string) {
  if (!(loan.journal ?? []).some((j) => j.type === "REPAYMENT" && j.reference === reference)) return;
  const lines: JournalLine[] = [...repaymentNet(loan, reference)]
    .filter(([, v]) => v !== 0)
    .map(([account, v]) => ({ account, debit: v < 0 ? -v : 0, credit: v > 0 ? v : 0 }));
  if (!lines.length) return;
  loan.journal!.push({ id: newId(ctx.db, "jnl"), date, type: "REPAYMENT_REVERSAL", reference, memo: `Reversal of ${reference} — ${reason}`, lines, postedBy: ctx.actor.name, postedAt: ctx.now });
}

const allocationRoles: [keyof Allocation, LedgerRole][] = [
  ["principal", "LOANS_RECEIVABLE"],
  ["interest", "INTEREST_INCOME"],
  ["fee", "FEE_INCOME"],
  ["penalty", "PENALTY_RECEIVABLE"],
  ["advance", "ADVANCE_CREDIT"],
];

/**
 * Keeps the journal in step with re-derived allocations: posting a back-dated payment (or a reversal, penalty or
 * waiver) can re-allocate earlier payments through the waterfall, so each posted payment of the active schedule whose
 * journalled allocation differs from its current allocation gets an adjustment entry for the differences.
 */
export function syncAllocationJournal(ctx: Ctx, loan: Loan, activeVersion: number | undefined, date: IsoDate) {
  for (const r of loan.repayments) {
    if (r.status !== "POSTED" || r.scheduleVersion !== activeVersion || !r.allocation) continue;
    if (!(loan.journal ?? []).some((j) => j.type === "REPAYMENT" && j.reference === r.reference)) continue;
    const net = repaymentNet(loan, r.reference);
    const legs: Leg[] = [];
    for (const [component, role] of allocationRoles) {
      const journalled = -(net.get(accountFor(ctx.db.config, role)) ?? 0);
      const delta = r.allocation[component] - journalled;
      if (delta > 0) legs.push({ role, credit: delta });
      else if (delta < 0) legs.push({ role, debit: -delta });
    }
    if (legs.length) postJournal(ctx, loan, { date, type: "ALLOCATION_ADJUSTMENT", reference: r.reference, memo: `Re-allocation of ${r.reference} after a change in posting order`, legs });
  }
}

/** Opening position of a migrated loan at cut-over: principal receivable and the held deposit against migration equity. Opening interest is recognised on receipt, like all interest. */
export function postOpeningBalanceJournal(ctx: Ctx, loan: Loan, date: IsoDate, principal: Minor, deposit: Minor, source: string) {
  postJournal(ctx, loan, {
    date,
    type: "OPENING_BALANCE",
    reference: source,
    memo: `Opening position of ${loan.ref} migrated from ${source}`,
    legs: [
      { role: "LOANS_RECEIVABLE", debit: principal },
      { role: "SECURITY_DEPOSIT", credit: deposit },
      principal >= deposit ? { role: "MIGRATION_EQUITY", credit: principal - deposit } : { role: "MIGRATION_EQUITY", debit: deposit - principal },
    ],
  });
}

/**
 * Restructure: capitalised interest and fees become principal (recognised as income now), capitalised penalties are
 * reclassified into principal; penalties not capitalised are forgiven.
 */
export function postRestructureJournal(ctx: Ctx, loan: Loan, date: IsoDate, p: { capitalize: boolean; interest: Minor; fee: Minor; penalty: Minor; reason: string }) {
  const legs: Leg[] = p.capitalize
    ? [
        { role: "LOANS_RECEIVABLE", debit: p.interest + p.fee + p.penalty },
        { role: "INTEREST_INCOME", credit: p.interest },
        { role: "FEE_INCOME", credit: p.fee },
        { role: "PENALTY_RECEIVABLE", credit: p.penalty },
      ]
    : [
        { role: "PENALTY_WAIVER_EXPENSE", debit: p.penalty },
        { role: "PENALTY_RECEIVABLE", credit: p.penalty },
      ];
  postJournal(ctx, loan, { date, type: "RESTRUCTURE", memo: `Restructure — ${p.reason}`, legs });
}

/** Refund of the held security deposit to the borrower. */
export function postDepositRefundJournal(ctx: Ctx, loan: Loan, date: IsoDate, amount: Minor, reference: string) {
  postJournal(ctx, loan, { date, type: "SECURITY_DEPOSIT_REFUND", reference, memo: `Security deposit refund on ${loan.ref}`, legs: [{ role: "SECURITY_DEPOSIT", debit: amount }, { role: "CASH", credit: amount }] });
}

export function postPenaltyJournal(ctx: Ctx, loan: Loan, date: IsoDate, amount: Minor, installmentNo: number) {
  postJournal(ctx, loan, { date, type: "PENALTY_ASSESSED", memo: `Late penalty on installment #${installmentNo}`, legs: [{ role: "PENALTY_RECEIVABLE", debit: amount }, { role: "PENALTY_INCOME", credit: amount }] });
}

export function postWaiverJournal(ctx: Ctx, loan: Loan, date: IsoDate, amount: Minor, reason: string) {
  postJournal(ctx, loan, { date, type: "PENALTY_WAIVER", memo: `Penalty waiver — ${reason}`, legs: [{ role: "PENALTY_WAIVER_EXPENSE", debit: amount }, { role: "PENALTY_RECEIVABLE", credit: amount }] });
}

/** Write-off: outstanding principal and assessed penalties are expensed; unpaid interest/fees were never recognised. */
export function postWriteOffJournal(ctx: Ctx, loan: Loan, date: IsoDate, principal: Minor, penalty: Minor, reason: string) {
  postJournal(ctx, loan, {
    date,
    type: "WRITE_OFF",
    memo: `Write-off — ${reason}`,
    legs: [
      { role: "WRITE_OFF_EXPENSE", debit: principal + penalty },
      { role: "LOANS_RECEIVABLE", credit: principal },
      { role: "PENALTY_RECEIVABLE", credit: penalty },
    ],
  });
}

/** Net balance per account (debit − credit) over a loan's journal. */
export function journalBalances(loan: Loan): Record<string, Minor> {
  const out: Record<string, Minor> = {};
  for (const j of loan.journal ?? []) for (const l of j.lines) out[l.account] = (out[l.account] ?? 0) + l.debit - l.credit;
  return out;
}

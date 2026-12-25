"use client";

import Link from "next/link";
import { useState } from "react";
import { AlarmClock, BellRing, CalendarClock, CalendarDays, CalendarRange } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  Checkbox,
  DataTable,
  EmptyState,
  Grid,
  Modal,
  ModuleHeader,
  SegmentedControl,
  StatCard,
  SubmitButton,
  type DataTableColumn,
  type Tone,
} from "@credigit/web-ui";

import { WhatsAppLink } from "@/components/whatsapp-link";
import { dueInstallments, dueText, reminderChannels, type DueInstallment } from "@/lib/domain/reminders";
import { ruleList } from "@/lib/domain/rules";
import type { NotificationChannel } from "@/lib/domain/types";
import { useCurrentUser, useDb, useFormat, useRun } from "@/lib/store/hooks";

const channelLabels: Record<NotificationChannel, string> = { EMAIL: "E-mail", SMS: "SMS", IN_APP: "In-app" };

const tone = (daysToDue: number): Tone => (daysToDue < 0 ? "danger" : daysToDue === 0 ? "warning" : "info");

/**
 * Due & overdue repayments: every unpaid installment with the days to (or past) its due date, overdue, due today and
 * in the configured look-ahead windows (rule repayments.due.windowsDays). Officers can open a WhatsApp chat and send
 * a reminder by e-mail and/or SMS; the automatic reminder schedule is set under Business rules → Repayment reminders.
 */
export function RepaymentsDueView() {
  const db = useDb();
  const fmt = useFormat();
  const run = useRun();
  const { can } = useCurrentUser();
  const [remindFor, setRemindFor] = useState<DueInstallment | null>(null);
  const windows = ruleList(db.config, "repayments.due.windowsDays")
    .map(Number)
    .filter((n) => n > 0)
    .sort((a, b) => a - b);
  const [view, setView] = useState("overdue");

  if (!can("repayments.due.view")) return <EmptyState title="No access" description="Viewing due and overdue repayments needs the “View due and overdue repayments” permission." />;
  const all = dueInstallments(db);
  const within = (days: number) => all.filter((r) => r.daysToDue >= 0 && r.daysToDue <= days);
  const overdue = all.filter((r) => r.daysToDue < 0);
  const today = all.filter((r) => r.daysToDue === 0);
  const rows = view === "overdue" ? overdue : view === "today" ? today : view === "all" ? all : within(Number(view.slice(1)));
  const sum = (list: DueInstallment[]) => list.reduce((a, r) => a + r.outstanding, 0);
  const windowLabel = (n: number) => (n % 30 === 0 ? `Next ${n / 30 === 1 ? "month" : `${n / 30} months`}` : n % 7 === 0 ? `Next ${n / 7 === 1 ? "week" : `${n / 7} weeks`}` : `Next ${n} days`);

  const columns: DataTableColumn<DueInstallment>[] = [
    {
      id: "loan",
      header: "Loan",
      accessor: "loanRef",
      sortable: true,
      cell: (r) => (
        <div>
          <Link href={`/loans/${r.loanId}`} className="whitespace-nowrap font-semibold text-link hover:underline">
            {r.loanRef}
          </Link>
          <div className="text-sm text-fg-muted">{r.borrowerName}</div>
        </div>
      ),
    },
    { id: "borrower", header: "Borrower", accessor: "borrowerName", hidden: true },
    { id: "installment", header: "Installment", accessor: "installmentNo", numeric: true, cell: (r) => `#${r.installmentNo}` },
    { id: "dueDate", header: "Due date", accessor: "dueDate", sortable: true, cell: (r) => fmt.date(r.dueDate) },
    { id: "days", header: "Days", accessor: "daysToDue", numeric: true, sortable: true, cell: (r) => <Badge tone={tone(r.daysToDue)}>{dueText(r.daysToDue)}</Badge>, csv: (r) => r.daysToDue },
    { id: "outstanding", header: "Amount due", accessor: "outstanding", numeric: true, sortable: true, cell: (r) => fmt.money(r.outstanding), csv: (r) => fmt.major(r.outstanding) },
    { id: "phone", header: "Phone", accessor: "phone", cell: (r) => r.phone || "—" },
    { id: "whatsapp", header: "WhatsApp", accessor: (r) => r.whatsappNumber ?? "", cell: (r) => (
        <WhatsAppLink
          number={r.whatsappNumber}
          context={r.daysToDue > 0 ? "repayment.upcoming" : r.daysToDue === 0 ? "repayment.dueToday" : "repayment.overdue"}
          values={{ borrowerName: r.borrowerName, loanRef: r.loanRef, amountDue: fmt.money(r.outstanding), dueDate: fmt.date(r.dueDate), dueText: dueText(r.daysToDue) }}
        />
      ),
    },
    {
      id: "reminder",
      header: "Last reminder",
      accessor: (r) => r.lastReminder?.at ?? "",
      sortable: true,
      cell: (r) =>
        r.lastReminder ? (
          <div className="text-sm">
            <div className="font-semibold text-fg">{fmt.date(r.lastReminder.date)}</div>
            <div className="text-fg-muted">
              {r.lastReminder.trigger === "AUTOMATIC" ? "Automatic" : r.lastReminder.by} · {r.lastReminder.channels.map((c) => channelLabels[c]).join(", ")}
            </div>
          </div>
        ) : (
          <span className="text-sm text-fg-subtle">None</span>
        ),
    },
    {
      id: "actions",
      header: "Actions",
      exportable: false,
      cell: (r) =>
        can("repayments.reminders.send") ? (
          <Button size="small" variant="tertiary" iconBefore={<BellRing className="size-4" />} onClick={() => setRemindFor(r)}>
            Send reminder
          </Button>
        ) : null,
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<CalendarClock className="size-6" />}
        eyebrow="Servicing"
        title="Due & overdue repayments"
        description={`Unpaid installments by due date, as of business date ${fmt.date(fmt.businessDate)}. Reminder schedule: Administration → Business rules → Repayment reminders.`}
        actions={
          can("repayments.reminders.send") ? (
            <SubmitButton variant="tertiary" iconBefore={<BellRing className="size-4" />} onClick={async () => void (await run("runRepaymentReminders", []))}>
              Run reminders now
            </SubmitButton>
          ) : undefined
        }
      />
      <Grid columns={{ base: 1, sm: 2, xl: 4 }} gap="medium">
        <StatCard label="Overdue" value={fmt.money(sum(overdue))} hint={`${overdue.length} installment(s)`} icon={<AlarmClock className="size-5" />} tone="danger" onClick={() => setView("overdue")} />
        <StatCard label="Due today" value={fmt.money(sum(today))} hint={`${today.length} installment(s)`} icon={<CalendarDays className="size-5" />} tone="warning" onClick={() => setView("today")} />
        {windows.slice(0, 2).map((n) => (
          <StatCard key={n} label={windowLabel(n)} value={fmt.money(sum(within(n)))} hint={`${within(n).length} installment(s), incl. today`} icon={<CalendarRange className="size-5" />} tone="info" onClick={() => setView(`w${n}`)} />
        ))}
      </Grid>
      <Card>
        <CardContent>
          <div className="flex flex-col gap-4">
            <SegmentedControl
              label="Show"
              value={view}
              onChange={setView}
              options={[
                { value: "overdue", label: `Overdue (${overdue.length})` },
                { value: "today", label: `Due today (${today.length})` },
                ...windows.map((n) => ({ value: `w${n}`, label: `${windowLabel(n)} (${within(n).length})` })),
                { value: "all", label: `All (${all.length})` },
              ]}
            />
            <DataTable
              key={view}
              label="Installments due"
              columns={columns}
              data={rows}
              getRowId={(r) => r.id}
              searchable
              defaultSort={{ id: "days", direction: "asc" }}
              exportFilename={`repayments-due-${view}.csv`}
              emptyState={<EmptyState title="Nothing due" description="No unpaid installments in this period." />}
            />
          </div>
        </CardContent>
      </Card>
      {remindFor && <ReminderModal row={remindFor} onClose={() => setRemindFor(null)} />}
    </div>
  );
}

function ReminderModal({ row, onClose }: { row: DueInstallment; onClose: () => void }) {
  const fmt = useFormat();
  const run = useRun();
  const reachable: Record<NotificationChannel, boolean> = { EMAIL: !!row.email, SMS: !!row.phone, IN_APP: false };
  const [channels, setChannels] = useState<NotificationChannel[]>(reminderChannels.filter((c) => reachable[c]));
  const toggle = (c: NotificationChannel, on: boolean) => setChannels((prev) => (on ? [...prev, c] : prev.filter((x) => x !== c)));
  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="Send repayment reminder"
      description={`${row.loanRef} — ${row.borrowerName} · installment #${row.installmentNo} due ${fmt.date(row.dueDate)} (${dueText(row.daysToDue)})`}
      footer={
        <>
          <Button variant="tertiary" onClick={onClose}>
            Cancel
          </Button>
          <SubmitButton
            disabled={!channels.length}
            onClick={async () => {
              if (await run("sendRepaymentReminder", [row.loanId, { channels }])) onClose();
            }}
          >
            Send reminder
          </SubmitButton>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-sm text-fg-muted">The message text is the &ldquo;Repayment reminder&rdquo; template under Administration → Notifications.</p>
        {reminderChannels.map((c) => (
          <Checkbox
            key={c}
            label={channelLabels[c]}
            description={c === "EMAIL" ? row.email || "No e-mail address on file" : row.phone || "No phone number on file"}
            checked={channels.includes(c)}
            disabled={!reachable[c]}
            onChange={(e) => toggle(c, e.target.checked)}
          />
        ))}
      </div>
    </Modal>
  );
}

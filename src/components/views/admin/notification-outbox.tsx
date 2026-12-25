"use client";

import { useCallback, useEffect, useState } from "react";
import { RefreshCw, Send } from "lucide-react";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  DataTable,
  DescriptionList,
  Drawer,
  EmptyState,
  Field,
  Grid,
  HtmlTemplatePreview,
  SearchField,
  Select,
  Spinner,
  StatCard,
  SubmitButton,
  type DataTableColumn,
  type Tone,
} from "@credigit/web-ui";

import { api, ApiError } from "@/lib/api/client";
import { notificationEvent, notificationEvents } from "@/lib/domain/notification-events";
import { useCurrentUser, useFormat } from "@/lib/store/hooks";

type OutboxItem = {
  id: string;
  event: string;
  channel: "EMAIL" | "SMS";
  audience: "BORROWER" | "STAFF";
  recipient: string;
  recipientName: string;
  subject: string;
  body: string;
  entityType: string;
  entityId: string;
  status: "PENDING" | "SENT" | "FAILED";
  attempts: number;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
  nextAttemptAt: string;
  hasHtml: boolean;
  html?: string | null;
};
type OutboxPage = { items: OutboxItem[]; total: number; byStatus: Partial<Record<OutboxItem["status"], number>> };

const statusTone: Record<OutboxItem["status"], Tone> = { PENDING: "info", SENT: "success", FAILED: "danger" };
const statusLabel: Record<OutboxItem["status"], string> = { PENDING: "Pending", SENT: "Sent", FAILED: "Failed" };
const ALL = "";

/**
 * Notification outbox: every e-mail and SMS with its delivery status, newest first, filtered by status, channel, event
 * and recipient. Opening a message shows its text and HTML rendering; failed or pending messages can be sent again
 * (permission "notifications.outbox.retry", audited).
 */
export function OutboxPanel() {
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const [status, setStatus] = useState(ALL);
  const [channel, setChannel] = useState(ALL);
  const [event, setEvent] = useState(ALL);
  const [q, setQ] = useState("");
  const [page, setPage] = useState<OutboxPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const params = new URLSearchParams({ limit: "500", ...(status ? { status } : {}), ...(channel ? { channel } : {}), ...(event ? { event } : {}), ...(q.trim() ? { q: q.trim() } : {}) });
    try {
      setPage(await api<OutboxPage>(`/notifications?${params}`));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The outbox could not be loaded.");
    }
  }, [status, channel, event, q]);

  useEffect(() => {
    // Filters reload after a short pause so typing in the search box doesn't fire a request per key.
    const t = window.setTimeout(() => void load(), 300);
    return () => window.clearTimeout(t);
  }, [load]);

  const columns: DataTableColumn<OutboxItem>[] = [
    { id: "createdAt", header: "Queued", accessor: "createdAt", sortable: true, cell: (r) => fmt.dateTime(r.createdAt) },
    { id: "event", header: "Event", accessor: (r) => notificationEvent(r.event)?.label ?? r.event, sortable: true },
    { id: "channel", header: "Channel", accessor: "channel", cell: (r) => (r.channel === "EMAIL" ? "E-mail" : "SMS") },
    {
      id: "recipient",
      header: "Recipient",
      accessor: "recipient",
      cell: (r) => (
        <div>
          <div className="font-semibold text-fg">{r.recipientName || r.recipient}</div>
          {r.recipientName && <div className="text-sm text-fg-muted">{r.recipient}</div>}
        </div>
      ),
    },
    { id: "subject", header: "Subject / message", accessor: (r) => r.subject || r.body, cell: (r) => <span className="line-clamp-2 max-w-md">{r.subject || r.body}</span> },
    { id: "status", header: "Status", accessor: "status", sortable: true, cell: (r) => <Badge tone={statusTone[r.status]}>{statusLabel[r.status]}</Badge> },
    { id: "attempts", header: "Attempts", accessor: "attempts", numeric: true },
    {
      id: "actions",
      header: "",
      exportable: false,
      cell: (r) => (
        <Button size="small" variant="tertiary" onClick={() => setOpenId(r.id)}>
          View
        </Button>
      ),
    },
  ];

  const counts = page?.byStatus ?? {};
  return (
    <div className="flex flex-col gap-6">
      <Grid columns={{ base: 1, sm: 3 }} gap="medium">
        <StatCard label="Sent" value={String(counts.SENT ?? 0)} tone="success" onClick={() => setStatus("SENT")} />
        <StatCard label="Pending" value={String(counts.PENDING ?? 0)} tone="info" onClick={() => setStatus("PENDING")} />
        <StatCard label="Failed" value={String(counts.FAILED ?? 0)} tone="danger" onClick={() => setStatus("FAILED")} />
      </Grid>
      <Card>
        <CardHeader layout="stack" actions={<Button variant="tertiary" size="small" iconBefore={<RefreshCw className="size-4" />} onClick={() => void load()}>Refresh</Button>}>
          <CardTitle>Outbox</CardTitle>
          <CardDescription>E-mail and SMS messages, newest first. Failed messages are retried automatically (Business rules → Notifications) and can be sent again from here.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-4">
            <Grid columns={{ base: 1, md: 4 }} gap="medium">
              <Field label="Search">
                <SearchField label="Recipient or subject" value={q} onValueChange={setQ} clearable placeholder="name, e-mail, phone or subject" />
              </Field>
              <Field label="Status">
                <Select value={status} onChange={(e) => setStatus(e.target.value)} options={[{ value: ALL, label: "All statuses" }, ...(["PENDING", "SENT", "FAILED"] as const).map((s) => ({ value: s, label: statusLabel[s] }))]} />
              </Field>
              <Field label="Channel">
                <Select value={channel} onChange={(e) => setChannel(e.target.value)} options={[{ value: ALL, label: "All channels" }, { value: "EMAIL", label: "E-mail" }, { value: "SMS", label: "SMS" }]} />
              </Field>
              <Field label="Event">
                <Select value={event} onChange={(e) => setEvent(e.target.value)} options={[{ value: ALL, label: "All events" }, ...notificationEvents.map((e) => ({ value: e.event, label: e.label }))]} />
              </Field>
            </Grid>
            {error && <Alert tone="danger" title="Outbox unavailable">{error}</Alert>}
            {!page && !error ? (
              <Spinner label="Loading outbox" />
            ) : (
              <DataTable
                label="Notification outbox"
                columns={columns}
                data={page?.items ?? []}
                getRowId={(r) => r.id}
                defaultSort={{ id: "createdAt", direction: "desc" }}
                exportFilename="notification-outbox.csv"
                emptyState={<EmptyState title="No messages" description="Nothing matches these filters yet." />}
              />
            )}
            {page && page.total > page.items.length && <p className="text-sm text-fg-muted">Showing the newest {page.items.length} of {page.total}; narrow the filters to find older messages.</p>}
          </div>
        </CardContent>
      </Card>
      <OutboxMessageDrawer id={openId} canResend={can("notifications.outbox.retry")} onClose={() => setOpenId(null)} onResent={() => void load()} />
    </div>
  );
}

function OutboxMessageDrawer({ id, canResend, onClose, onResent }: { id: string | null; canResend: boolean; onClose: () => void; onResent: () => void }) {
  const fmt = useFormat();
  const [msg, setMsg] = useState<{ id: string; data: OutboxItem | null; error?: string } | null>(null);
  const current = id && msg?.id === id ? msg : null;

  useEffect(() => {
    if (!id) return;
    let live = true;
    api<OutboxItem>(`/notifications/${encodeURIComponent(id)}`)
      .then((data) => live && setMsg({ id, data }))
      .catch((e: unknown) => live && setMsg({ id, data: null, error: e instanceof ApiError ? e.message : "The message could not be loaded." }));
    return () => {
      live = false;
    };
  }, [id]);

  const m = current?.data;
  const resend = async () => {
    if (!m) return;
    await api(`/notifications/${encodeURIComponent(m.id)}/resend`, { method: "POST" });
    setMsg({ id: m.id, data: { ...m, status: "PENDING", attempts: 0, lastError: null } });
    onResent();
  };

  return (
    <Drawer open={!!id} onOpenChange={(o) => !o && onClose()} size="xlarge" title={m ? notificationEvent(m.event)?.label ?? m.event : "Message"} description={m ? `${m.channel === "EMAIL" ? "E-mail" : "SMS"} to ${m.recipientName || m.recipient}` : undefined}>
      {!current ? (
        <Spinner label="Loading message" />
      ) : current.error || !m ? (
        <Alert tone="danger" title="Not available">{current.error}</Alert>
      ) : (
        <div className="flex flex-col gap-6">
          <DescriptionList
            columns={2}
            items={[
              { label: "Status", value: <Badge tone={statusTone[m.status]}>{statusLabel[m.status]}</Badge> },
              { label: "Attempts", value: String(m.attempts) },
              { label: "Recipient", value: `${m.recipientName ? `${m.recipientName} · ` : ""}${m.recipient}` },
              { label: "Audience", value: m.audience === "BORROWER" ? "Borrower / customer" : "Staff" },
              { label: "Queued", value: fmt.dateTime(m.createdAt) },
              { label: m.status === "SENT" ? "Sent" : "Next attempt", value: fmt.dateTime(m.status === "SENT" ? m.sentAt ?? undefined : m.nextAttemptAt) },
              { label: "About", value: `${m.entityType} ${m.entityId}` },
              ...(m.lastError ? [{ label: "Last error", value: m.lastError, span: 2 as const }] : []),
            ]}
          />
          {canResend && m.status !== "SENT" && (
            <div>
              <SubmitButton iconBefore={<Send className="size-4" />} onClick={resend}>
                Send again now
              </SubmitButton>
            </div>
          )}
          {m.html ? (
            <HtmlTemplatePreview html={m.html} subject={m.subject} to={m.recipient} frameTitle="Sent e-mail" />
          ) : (
            <Card>
              <CardContent>
                {m.subject && <p className="mb-2 font-semibold text-fg">{m.subject}</p>}
                <p className="whitespace-pre-wrap text-sm text-fg">{m.body}</p>
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </Drawer>
  );
}

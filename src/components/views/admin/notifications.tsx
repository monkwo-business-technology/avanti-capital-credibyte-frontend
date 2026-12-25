"use client";

import { useState } from "react";
import { Bell, Pencil } from "lucide-react";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Field,
  HtmlTemplatePreview,
  IconButton,
  Input,
  Modal,
  ModuleHeader,
  PermissionGate,
  Stack,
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

import { renderEmailHtml } from "@/lib/domain/email-html";
import { notificationEvent, notificationEvents, whatsappContext, whatsappContexts } from "@/lib/domain/notification-events";
import { renderTemplate } from "@/lib/domain/notifications";
import type { NotificationAudience, NotificationChannel, NotificationTemplate, WhatsAppTemplate } from "@/lib/domain/types";
import { useCurrentUser, useDb, useRun } from "@/lib/store/hooks";

import { OutboxPanel } from "./notification-outbox";

const channelLabel: Record<NotificationChannel, string> = { EMAIL: "E-mail", SMS: "SMS", IN_APP: "In-app" };
/** In-app messages go to staff users' inbox only. */
const channelsFor = (audience: NotificationAudience): NotificationChannel[] => (audience === "STAFF" ? ["EMAIL", "SMS", "IN_APP"] : ["EMAIL", "SMS"]);

/**
 * Administration → Notifications (TD-005): message templates per event, channel (e-mail, SMS, in-app) and audience,
 * the pre-filled WhatsApp messages officers send from the app, and the outbox of e-mail and SMS deliveries.
 */
export function NotificationsView() {
  const { can } = useCurrentUser();
  const manage = can("config.manage");
  const outbox = manage || can("audit.view");

  return (
    <PermissionGate allowed={outbox} description="Your role cannot manage notifications.">
      <div className="flex flex-col gap-6">
        <ModuleHeader
          icon={<Bell className="size-6" />}
          eyebrow="Administration"
          title="Notifications"
          description="E-mail, SMS and in-app messages sent when loans, payments, documents and approvals change, the WhatsApp messages officers send, and the delivery outbox."
        />
        <Tabs
          label="Notifications"
          items={[
            ...(manage
              ? [
                  { id: "templates", label: "Message templates", content: <TemplatesPanel /> },
                  { id: "whatsapp", label: "WhatsApp messages", content: <WhatsAppPanel /> },
                ]
              : []),
            { id: "outbox", label: "Outbox", content: <OutboxPanel /> },
          ]}
        />
      </div>
    </PermissionGate>
  );
}

/** Sample values for previews: each placeholder shows its own name, so administrators see where values go. */
const sampleValues = (placeholders: string[], institution: string) => Object.fromEntries([...placeholders.map((p) => [p, `[${p}]`]), ["institution", institution]]);

function TemplatesPanel() {
  const db = useDb();
  const run = useRun();
  const [editing, setEditing] = useState<NotificationTemplate | null>(null);
  const templates = db.config.notificationTemplates ?? [];

  // Every event/channel/audience combination is listed, so administrators can add a message where none is configured.
  const rows = notificationEvents.flatMap((e) =>
    e.audiences.flatMap((audience) =>
      channelsFor(audience).map(
        (channel) =>
          templates.find((t) => t.event === e.event && t.channel === channel && t.audience === audience) ?? { event: e.event, channel, audience, enabled: false, subject: "", body: "" },
      ),
    ),
  );
  const def = editing ? notificationEvent(editing.event) : undefined;
  const sample = editing && def ? sampleValues(def.placeholders, db.config.settings.institutionName) : {};
  const previewHtml = editing?.channel === "EMAIL" ? renderEmailHtml(db.config, { subject: renderTemplate(editing.subject, sample), body: renderTemplate(editing.body, sample) }) : "";

  return (
    <Card>
      <CardHeader layout="stack">
        <CardTitle>Message templates</CardTitle>
        <CardDescription>
          Disabled or empty messages are not sent. Recipients without an e-mail address or phone number are skipped. E-mails are sent in the branded HTML layout (colour, logo and footer:
          Business rules → Notifications) with a plain-text copy; in-app messages appear in staff members&rsquo; notification bell.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHead>
            <TableRow>
              <TableHeaderCell>Event</TableHeaderCell>
              <TableHeaderCell>Audience</TableHeaderCell>
              <TableHeaderCell>Channel</TableHeaderCell>
              <TableHeaderCell>Subject / message</TableHeaderCell>
              <TableHeaderCell>Status</TableHeaderCell>
              <TableHeaderCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((t) => (
              <TableRow key={`${t.event}|${t.audience}|${t.channel}`}>
                <TableCell>{notificationEvent(t.event)?.label ?? t.event}</TableCell>
                <TableCell>{t.audience === "BORROWER" ? "Borrower / customer" : "Staff"}</TableCell>
                <TableCell>{channelLabel[t.channel]}</TableCell>
                <TableCell className="max-w-md truncate">{t.subject || t.body || "—"}</TableCell>
                <TableCell>{t.enabled ? <Badge tone="success">On</Badge> : <Badge tone="neutral">Off</Badge>}</TableCell>
                <TableCell>
                  <IconButton label={`Edit ${t.event} ${t.channel}`} icon={<Pencil className="size-4" />} variant="text" size="small" onClick={() => setEditing(t)} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
      <Modal
        open={!!editing}
        onOpenChange={(o) => !o && setEditing(null)}
        size={editing?.channel === "EMAIL" ? "large" : undefined}
        title={editing ? `${def?.label ?? editing.event} — ${channelLabel[editing.channel].toLowerCase()} to ${editing.audience === "BORROWER" ? "borrower" : "staff"}` : ""}
        footer={
          <>
            <Button variant="tertiary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <SubmitButton onClick={() => editing && void run("saveNotificationTemplate", [editing]).then((r) => r && setEditing(null))}>Save</SubmitButton>
          </>
        }
      >
        {editing && (
          <Stack gap="medium">
            <Switch label="Send this message" checked={editing.enabled} onCheckedChange={(c) => setEditing({ ...editing, enabled: c })} />
            {editing.channel !== "SMS" && (
              <Field label={editing.channel === "EMAIL" ? "Subject" : "Headline"} htmlFor="nt-subject" required>
                <Input id="nt-subject" value={editing.subject} onChange={(e) => setEditing({ ...editing, subject: e.target.value })} />
              </Field>
            )}
            <Field
              label="Message"
              htmlFor="nt-body"
              required
              description={`Placeholders: ${(def?.placeholders ?? []).map((p) => `{{${p}}}`).join(", ")}${editing.channel === "EMAIL" ? ". Separate paragraphs with a blank line." : ""}`}
            >
              <Textarea id="nt-body" rows={editing.channel === "EMAIL" ? 8 : 3} value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
            </Field>
            {editing.channel === "EMAIL" && (
              <Field label="Preview" description="Placeholders are shown as [name]; real messages carry the values.">
                <HtmlTemplatePreview html={previewHtml} subject={renderTemplate(editing.subject, sample)} frameTitle="E-mail preview" />
              </Field>
            )}
          </Stack>
        )}
      </Modal>
    </Card>
  );
}

function WhatsAppPanel() {
  const db = useDb();
  const run = useRun();
  const [editing, setEditing] = useState<WhatsAppTemplate | null>(null);
  const templates = db.config.whatsappTemplates ?? [];
  const rows = whatsappContexts.map((c) => templates.find((t) => t.context === c.context) ?? { context: c.context, body: "" });
  const def = editing ? whatsappContext(editing.context) : undefined;
  const preview = editing && def ? renderTemplate(editing.body, sampleValues(def.placeholders, db.config.settings.institutionName)) : "";

  return (
    <Card>
      <CardHeader layout="stack">
        <CardTitle>WhatsApp messages</CardTitle>
        <CardDescription>
          When an officer clicks a borrower&rsquo;s WhatsApp number, WhatsApp opens (wa.me) on a chat with the number and this message already typed for the situation. The officer reviews and sends it;
          the application sends nothing itself. The link format and country code are under Business rules → Borrowers &amp; KYC.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHead>
            <TableRow>
              <TableHeaderCell>Situation</TableHeaderCell>
              <TableHeaderCell>Message</TableHeaderCell>
              <TableHeaderCell />
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((t) => (
              <TableRow key={t.context}>
                <TableCell>{whatsappContext(t.context)?.label ?? t.context}</TableCell>
                <TableCell className="max-w-xl truncate">{t.body || "— (opens an empty chat)"}</TableCell>
                <TableCell>
                  <IconButton label={`Edit WhatsApp ${t.context}`} icon={<Pencil className="size-4" />} variant="text" size="small" onClick={() => setEditing(t)} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
      <Modal
        open={!!editing}
        onOpenChange={(o) => !o && setEditing(null)}
        title={editing ? `WhatsApp — ${def?.label ?? editing.context}` : ""}
        footer={
          <>
            <Button variant="tertiary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <SubmitButton onClick={() => editing && void run("saveWhatsAppTemplate", [editing]).then((r) => r && setEditing(null))}>Save</SubmitButton>
          </>
        }
      >
        {editing && (
          <Stack gap="medium">
            <Field label="Message" htmlFor="wa-body" required description={`Placeholders: ${(def?.placeholders ?? []).map((p) => `{{${p}}}`).join(", ")}`}>
              <Textarea id="wa-body" rows={5} value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
            </Field>
            <Field label="Preview">
              <p className="whitespace-pre-wrap rounded-2xl bg-fg/5 p-3 text-sm text-fg">{preview || "—"}</p>
            </Field>
          </Stack>
        )}
      </Modal>
    </Card>
  );
}

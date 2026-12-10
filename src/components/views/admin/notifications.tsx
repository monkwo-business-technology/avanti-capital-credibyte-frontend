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
  Textarea,
} from "@credigit/web-ui";

import { notificationEvent, notificationEvents } from "@/lib/domain/notification-events";
import type { NotificationTemplate } from "@/lib/domain/types";
import { useCurrentUser, useDb, useRun } from "@/lib/store/hooks";

const channels: NotificationTemplate["channel"][] = ["EMAIL", "SMS"];

/** Administration → Notifications: the configurable message templates for each notification event (TD-005). */
export function NotificationsView() {
  const db = useDb();
  const { can } = useCurrentUser();
  const run = useRun();
  const [editing, setEditing] = useState<NotificationTemplate | null>(null);
  const manage = can("config.manage");
  const templates = db.config.notificationTemplates ?? [];

  // Every event/channel/audience combination is listed, so administrators can add a message where none is configured.
  const rows = notificationEvents.flatMap((e) =>
    e.audiences.flatMap((audience) =>
      channels.map(
        (channel) =>
          templates.find((t) => t.event === e.event && t.channel === channel && t.audience === audience) ?? { event: e.event, channel, audience, enabled: false, subject: "", body: "" },
      ),
    ),
  );
  const def = editing ? notificationEvent(editing.event) : undefined;

  return (
    <PermissionGate allowed={manage} description="Your role cannot manage notifications.">
      <div className="flex flex-col gap-6">
        <ModuleHeader
          icon={<Bell className="size-6" />}
          eyebrow="Administration"
          title="Notifications"
          description="E-mail and SMS messages sent when loans, payments and approvals change. Use {{placeholders}} to insert details."
        />
        <Card>
          <CardHeader layout="stack">
            <CardTitle>Message templates</CardTitle>
            <CardDescription>Disabled or empty messages are not sent. Recipients without an e-mail address or phone number are skipped.</CardDescription>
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
                    <TableCell>{t.audience === "BORROWER" ? "Borrower" : "Staff"}</TableCell>
                    <TableCell>{t.channel === "EMAIL" ? "E-mail" : "SMS"}</TableCell>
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
        </Card>
        <Modal
          open={!!editing}
          onOpenChange={(o) => !o && setEditing(null)}
          title={editing ? `${def?.label ?? editing.event} — ${editing.channel === "EMAIL" ? "e-mail" : "SMS"} to ${editing.audience === "BORROWER" ? "borrower" : "staff"}` : ""}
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
              {editing.channel === "EMAIL" && (
                <Field label="Subject" htmlFor="nt-subject" required>
                  <Input id="nt-subject" value={editing.subject} onChange={(e) => setEditing({ ...editing, subject: e.target.value })} />
                </Field>
              )}
              <Field label="Message" htmlFor="nt-body" required description={`Placeholders: ${(def?.placeholders ?? []).map((p) => `{{${p}}}`).join(", ")}`}>
                <Textarea id="nt-body" rows={editing.channel === "EMAIL" ? 8 : 3} value={editing.body} onChange={(e) => setEditing({ ...editing, body: e.target.value })} />
              </Field>
            </Stack>
          )}
        </Modal>
      </div>
    </PermissionGate>
  );
}

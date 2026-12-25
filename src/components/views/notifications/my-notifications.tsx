"use client";

import Link from "next/link";
import { useState } from "react";
import { Bell, CheckCheck } from "lucide-react";
import { Badge, Button, Card, CardContent, EmptyState, ModuleHeader, NotificationList, SegmentedControl } from "@credigit/web-ui";

import { toAppNotifications, useInbox } from "@/components/inbox";
import { useCurrentUser, useFormat } from "@/lib/store/hooks";

/** The signed-in staff user's in-app notifications: newest first, filter unread, mark read. */
export function MyNotificationsView() {
  const fmt = useFormat();
  const { can } = useCurrentUser();
  const allowed = can("notifications.inbox.view");
  const [limit, setLimit] = useState(50);
  const [show, setShow] = useState<"all" | "unread">("all");
  const inbox = useInbox(allowed, limit);

  if (!allowed) return <EmptyState title="No access" description="Receiving in-app notifications needs the “Receive and read in-app notifications” permission." />;
  const items = show === "unread" ? inbox.items.filter((n) => !n.readAt) : inbox.items;

  return (
    <div className="flex flex-col gap-6">
      <ModuleHeader
        icon={<Bell className="size-6" />}
        eyebrow="Inbox"
        title="My notifications"
        description="Messages about the work you are involved in: approvals waiting for you, loans you look after, documents to verify and more."
        actions={
          <Button variant="tertiary" iconBefore={<CheckCheck className="size-4" />} disabled={!inbox.unread} onClick={() => void inbox.markAllRead()}>
            Mark all as read
          </Button>
        }
      />
      <Card>
        <CardContent>
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <SegmentedControl
                label="Show"
                value={show}
                onChange={(v) => setShow(v as "all" | "unread")}
                options={[
                  { value: "all", label: "All" },
                  { value: "unread", label: "Unread" },
                ]}
              />
              <Badge tone={inbox.unread ? "info" : "neutral"}>{inbox.unread} unread</Badge>
            </div>
            {items.length === 0 ? (
              <EmptyState title={show === "unread" ? "No unread notifications" : "No notifications yet"} description="New messages appear here and in the bell at the top." />
            ) : (
              <NotificationList
                hideTitle
                notifications={toAppNotifications(items, (iso) => fmt.dateTime(iso))}
                onMarkRead={(id) => void inbox.markRead(id)}
                onNotificationClick={(n) => void inbox.markRead(n.id)}
                filters={[]}
                linkComponent={Link}
              />
            )}
            {inbox.items.length >= limit && (
              <Button variant="text" onClick={() => setLimit((n) => n + 50)}>
                Show older notifications
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

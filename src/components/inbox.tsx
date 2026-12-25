"use client";

import { useCallback, useEffect, useState } from "react";
import type { AppNotification, AppNotificationTone } from "@credigit/web-ui";

import { api } from "@/lib/api/client";
import { appConfig } from "@/lib/app-config";

/** One stored in-app notification of the signed-in staff user (GET /me/notifications). */
export type InboxItem = { id: string; event: string; subject: string; body: string; entityType: string; entityId: string; createdAt: string; readAt: string | null };

/** Page of the record a notification is about. */
export function inboxHref(n: Pick<InboxItem, "entityType" | "entityId">): string | undefined {
  switch (n.entityType) {
    case "Loan":
      return `/loans/${n.entityId}`;
    case "Borrower":
      return `/borrowers/${n.entityId}`;
    case "ApprovalRequest":
      return "/approvals";
    case "Investment":
      return `/investments/${n.entityId}`;
    case "Investor":
      return `/investors/${n.entityId}`;
    default:
      return undefined;
  }
}

const dangerWords = ["delinquent", "inArrears", "broken", "rejected", "writtenOff", "Expired", "unavailable", "escalated"];
const successWords = ["approved", "disbursed", "verified", "closed", "kept", "posted", "confirmed"];

export function inboxTone(event: string): AppNotificationTone {
  if (dangerWords.some((w) => event.includes(w))) return "danger";
  if (successWords.some((w) => event.includes(w))) return "success";
  return "info";
}

/** Chapter-like grouping used by the bell's filter tabs. */
export function inboxCategory(event: string): string {
  if (event.startsWith("approval.")) return "approvals";
  if (/^(loan\.(inArrears|delinquent|writtenOff|escalated|restructured)|promise\.|penalty\.)/.test(event)) return "collections";
  return "other";
}

/**
 * The signed-in user's in-app inbox, refreshed on the app's polling interval. `enabled` is false for users without
 * the inbox permission (nothing is fetched).
 */
export function useInbox(enabled: boolean, limit = 20) {
  const [items, setItems] = useState<InboxItem[]>([]);
  const [unread, setUnread] = useState(0);

  const [tick, setTick] = useState(0);
  const refresh = useCallback(() => setTick((t) => t + 1), []);

  useEffect(() => {
    if (!enabled) return;
    let live = true;
    const load = () =>
      api<{ items: InboxItem[]; unread: number }>(`/me/notifications?limit=${limit}`)
        .then((r) => {
          if (!live) return;
          setItems(r.items);
          setUnread(r.unread);
        })
        // Transient errors are retried on the next tick; a 401 ends the session in the API client.
        .catch(() => undefined);
    load();
    const timer = appConfig.snapshotPollMs > 0 ? window.setInterval(load, appConfig.snapshotPollMs) : undefined;
    return () => {
      live = false;
      if (timer) window.clearInterval(timer);
    };
  }, [enabled, limit, tick]);

  const markRead = useCallback(
    async (id: string) => {
      setItems((list) => list.map((n) => (n.id === id && !n.readAt ? { ...n, readAt: new Date().toISOString() } : n)));
      const r = await api<{ unread: number }>(`/me/notifications/${encodeURIComponent(id)}/read`, { method: "POST" });
      setUnread(r.unread);
    },
    [],
  );
  const markAllRead = useCallback(async () => {
    setItems((list) => list.map((n) => (n.readAt ? n : { ...n, readAt: new Date().toISOString() })));
    const r = await api<{ unread: number }>("/me/notifications/read-all", { method: "POST" });
    setUnread(r.unread);
  }, []);

  return { items, unread, refresh, markRead, markAllRead };
}

/** Inbox items in the shape of the library's notification list. */
export function toAppNotifications(items: InboxItem[], time: (iso: string) => string): AppNotification[] {
  return items.map((n) => ({ id: n.id, title: n.subject, body: n.body || undefined, time: time(n.createdAt), tone: inboxTone(n.event), read: !!n.readAt, href: inboxHref(n), category: inboxCategory(n.event) }));
}

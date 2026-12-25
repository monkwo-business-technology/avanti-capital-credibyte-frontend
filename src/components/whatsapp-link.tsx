"use client";

import { TextLink } from "@credigit/web-ui";

import { whatsappLink, whatsappMessage } from "@/lib/domain/whatsapp";
import { useCurrentUser, useDb } from "@/lib/store/hooks";

/**
 * A WhatsApp number as a link that opens a WhatsApp chat (wa.me) with the message for `context` already typed in
 * (Administration → Notifications → WhatsApp). The officer's name and the institution are filled in automatically;
 * `values` supplies the rest (borrowerName, loanRef, amountDue...). Nothing is sent until the officer sends it.
 */
export function WhatsAppLink({ number, context, values = {} }: { number?: string; context?: string; values?: Record<string, string | number | undefined> }) {
  const db = useDb();
  const { user } = useCurrentUser();
  const text = whatsappMessage(db.config, context, { officerName: user?.name, ...values });
  const href = whatsappLink(db.config, number, text);
  if (!number?.trim()) return <>—</>;
  if (!href) return <>{number}</>;
  return (
    <TextLink href={href} external title={text ? `Open WhatsApp with: “${text}”` : "Open a chat in WhatsApp"}>
      {number}
    </TextLink>
  );
}

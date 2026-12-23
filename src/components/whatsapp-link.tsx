"use client";

import { TextLink } from "@credigit/web-ui";

import { whatsappLink } from "@/lib/domain/whatsapp";
import { useDb } from "@/lib/store/hooks";

/** A WhatsApp number as a link that opens a chat in the WhatsApp app installed on this computer. */
export function WhatsAppLink({ number }: { number?: string }) {
  const db = useDb();
  const href = whatsappLink(db.config, number);
  if (!number?.trim()) return <>—</>;
  if (!href) return <>{number}</>;
  return (
    <TextLink href={href} title="Open a chat in WhatsApp">
      {number}
    </TextLink>
  );
}

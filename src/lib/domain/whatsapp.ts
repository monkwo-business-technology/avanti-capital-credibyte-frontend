/**
 * WhatsApp outreach: an officer clicks a borrower's WhatsApp number and WhatsApp opens on a chat with that number and
 * a message already typed for the situation (repayment due, overdue, documents missing...). Nothing is sent by the
 * application: the officer reviews and sends it in WhatsApp. The link format (wa.me) and the country code added to
 * local numbers are business rules (borrowers.whatsapp.linkTemplate, borrowers.whatsapp.countryCode); the messages
 * are configuration (Config.whatsappTemplates, Administration → Notifications → WhatsApp).
 */
import { renderTemplate } from "./notifications";
import { ruleText } from "./rules";
import type { Config } from "./types";

export { whatsappContext, whatsappContexts, type WhatsAppContextDef } from "./notification-events";

/**
 * The number in international form without "+" or separators: "+234 812 770 5733" and "0812 770 5733" both become
 * "2348127705733" (a leading 0 is replaced by the configured country code). Empty when there are no digits.
 */
export function whatsappDigits(config: Config, number: string | undefined): string {
  const raw = (number ?? "").trim();
  const digits = raw.replace(/\D/g, "");
  if (!digits) return "";
  if (raw.startsWith("+")) return digits;
  if (digits.startsWith("00")) return digits.slice(2);
  if (digits.startsWith("0")) return ruleText(config, "borrowers.whatsapp.countryCode").replace(/\D/g, "") + digits.slice(1);
  return digits;
}

/** The configured message for a context with its values filled in; empty when the context has no message. */
export function whatsappMessage(config: Config, context: string | undefined, values: Record<string, string | number | undefined>): string {
  if (!context) return "";
  const template = config.whatsappTemplates?.find((t) => t.context === context);
  return template ? renderTemplate(template.body, { institution: config.settings.institutionName, ...values }).trim() : "";
}

/**
 * Link that opens a WhatsApp chat with the number and, when given, the message typed in (URL-encoded, so spaces become
 * %20). The template's {{number}} is the international number and {{text}} the encoded message; an empty message
 * leaves no "?text=" behind. Undefined when there is no number.
 */
export function whatsappLink(config: Config, number: string | undefined, text = ""): string | undefined {
  const digits = whatsappDigits(config, number);
  if (!digits) return undefined;
  const link = renderTemplate(ruleText(config, "borrowers.whatsapp.linkTemplate"), { number: digits, text: encodeURIComponent(text) });
  return text ? link : link.replace(/[?&]text=$/, "");
}

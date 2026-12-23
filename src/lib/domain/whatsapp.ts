/**
 * WhatsApp outreach links. A click opens the WhatsApp app installed on the officer's computer on a chat with the
 * number. The link format and the country code added to local numbers are business rules
 * (borrowers.whatsapp.linkTemplate, borrowers.whatsapp.countryCode).
 */
import { renderTemplate } from "./notifications";
import { ruleText } from "./rules";
import type { Config } from "./types";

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

/** Link that opens a WhatsApp chat with the number, or undefined when there is no number. */
export function whatsappLink(config: Config, number: string | undefined): string | undefined {
  const digits = whatsappDigits(config, number);
  return digits ? renderTemplate(ruleText(config, "borrowers.whatsapp.linkTemplate"), { number: digits }) : undefined;
}

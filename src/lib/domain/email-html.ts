/**
 * HTML e-mail layout. Every e-mail template's text is rendered into one branded, mobile-friendly HTML layout
 * (table-based with inline styles, which e-mail clients need); the plain text is sent alongside it. The institution
 * name comes from settings; the accent colour, logo and footer are business rules (group "Notifications"), so the
 * layout follows the tenant's brand without code changes.
 */
import { ruleText } from "./rules";
import type { Config } from "./types";

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** Escaped text with links made clickable and single line breaks kept. */
function inline(text: string, accent: string): string {
  return escapeHtml(text)
    .replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, (url) => `<a href="${url}" style="color:${accent};text-decoration:underline;word-break:break-all">${url}</a>`)
    .replace(/\n/g, "<br>");
}

/** A CSS colour from a rule, or the fallback when the rule holds something that is not a plain hex colour. */
function safeColor(value: string, fallback: string): string {
  return /^#[0-9a-fA-F]{3,8}$/.test(value.trim()) ? value.trim() : fallback;
}

export type EmailContent = { subject: string; body: string };

/** The e-mail as a complete HTML document. Paragraphs are separated by blank lines in the template text. */
export function renderEmailHtml(config: Config, email: EmailContent): string {
  const institution = config.settings.institutionName;
  const accent = safeColor(ruleText(config, "notifications.email.accentColor"), "#111827");
  const logoUrl = ruleText(config, "notifications.email.logoUrl").trim();
  const footer = ruleText(config, "notifications.email.footer").trim();
  const paragraphs = email.body
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#1f2937">${inline(p, accent)}</p>`)
    .join("");
  const brand = /^https:\/\//.test(logoUrl)
    ? `<img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(institution)}" height="32" style="display:block;height:32px;border:0">`
    : `<span style="font-size:18px;font-weight:700;color:#ffffff">${escapeHtml(institution)}</span>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(email.subject)}</title></head>
<body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden">
<tr><td style="background:${accent};padding:20px 28px">${brand}</td></tr>
<tr><td style="padding:28px">
<h1 style="margin:0 0 20px;font-size:20px;line-height:1.3;color:#111827">${escapeHtml(email.subject)}</h1>
${paragraphs}
</td></tr>
<tr><td style="padding:16px 28px 24px;border-top:1px solid #e5e7eb;font-size:12px;line-height:1.5;color:#6b7280">${footer ? `${inline(footer, accent)}<br>` : ""}${escapeHtml(institution)}</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

/**
 * User manual as a PDF: a cover page, a contents page with page numbers, then one chapter after another with each
 * tutorial's purpose, where to find it, numbered steps and tips. Built from the same tutorials as the in-app manual
 * (usually filtered to one role), in the browser ("Download PDF") and by `npm run manual:pdf`.
 */
import { jsPDF } from "jspdf";

import { byChapter } from "./select";
import type { ManualTopic } from "./types";

export type ManualPdfOptions = {
  institution: string;
  /** Who the manual is for, e.g. "Loan Officer" or "All roles". */
  audienceLabel: string;
  /** Date shown on the cover (already formatted). */
  generatedOn: string;
  topics: ManualTopic[];
};

// A4 portrait, millimetres.
const PAGE_W = 210;
const PAGE_H = 297;
const MARGIN = 18;
const TEXT_W = PAGE_W - MARGIN * 2;
const BOTTOM = PAGE_H - 20;
const INK = 20;
const MUTED = 100;
const RULE = 200;

/** The standard PDF fonts cover Latin-1 only: arrows, curly quotes and dashes become plain equivalents. */
export function pdfText(s: string): string {
  return s
    .replace(/→/g, ">")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .replace(/[^\x09\x0a\x0d\x20-\x7e\xa0-\xff]/g, "");
}

export function buildManualPdf(opts: ManualPdfOptions): jsPDF {
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const title = `${opts.institution} - User manual`;
  let y = MARGIN;

  const font = (size: number, style: "normal" | "bold" = "normal", gray = INK) => {
    doc.setFont("helvetica", style);
    doc.setFontSize(size);
    doc.setTextColor(gray);
  };
  const lineH = (size: number) => size * 0.42;
  const newPage = () => {
    doc.addPage();
    y = MARGIN;
  };
  const ensure = (h: number) => {
    if (y + h > BOTTOM) newPage();
  };
  /** Wrapped paragraph at `x` (indent) with width `w`; returns nothing, advances y. */
  const para = (text: string, size: number, opt: { x?: number; w?: number; style?: "normal" | "bold"; gray?: number; after?: number } = {}) => {
    const x = opt.x ?? MARGIN;
    font(size, opt.style, opt.gray);
    const lines = doc.splitTextToSize(pdfText(text), opt.w ?? TEXT_W - (x - MARGIN)) as string[];
    for (const line of lines) {
      ensure(lineH(size));
      doc.text(line, x, y + lineH(size) * 0.8);
      y += lineH(size);
    }
    y += opt.after ?? 0;
  };

  // Cover.
  font(12, "normal", MUTED);
  doc.text(pdfText(opts.institution), MARGIN, 70);
  font(30, "bold");
  doc.text("User manual", MARGIN, 86);
  font(16, "normal");
  doc.text(pdfText(`For: ${opts.audienceLabel}`), MARGIN, 100);
  doc.setDrawColor(RULE);
  doc.line(MARGIN, 108, PAGE_W - MARGIN, 108);
  y = 116;
  para("How to use this guide", 12, { style: "bold", after: 2 });
  para(
    "Each chapter covers one area of the application. Every tutorial says what the task is for, where to find it in the menu, and the steps to follow in order. Labels in quotes are the exact words on the screen. Tips explain rules and approvals that may apply.",
    10.5,
    { after: 3 },
  );
  para(
    "This guide only contains the tasks your role can perform. What a role may do is configured by your administrator, so if a screen or button described here is missing, ask your administrator to check your role. The latest version is always available in the application under Help > User manual.",
    10.5,
    { after: 6 },
  );
  font(10, "normal", MUTED);
  doc.text(pdfText(`Generated ${opts.generatedOn} - ${opts.topics.length} tutorials`), MARGIN, y);

  // Chapters (contents page is inserted after the cover once page numbers are known).
  const groups = byChapter(opts.topics);
  const contents: { label: string; page: number; level: 0 | 1 }[] = [];
  groups.forEach((g, gi) => {
    newPage();
    contents.push({ label: `${gi + 1}. ${g.chapter.label}`, page: doc.getNumberOfPages(), level: 0 });
    font(20, "bold");
    doc.text(pdfText(`${gi + 1}. ${g.chapter.label}`), MARGIN, y + 8);
    y += 12;
    doc.setDrawColor(RULE);
    doc.line(MARGIN, y, PAGE_W - MARGIN, y);
    y += 6;
    g.topics.forEach((t, ti) => {
      ensure(30);
      contents.push({ label: `${gi + 1}.${ti + 1} ${t.title}`, page: doc.getNumberOfPages(), level: 1 });
      para(`${gi + 1}.${ti + 1}  ${t.title}`, 13, { style: "bold", after: 1.5 });
      para(t.summary, 10.5, { after: 1.5 });
      para(`Where: ${t.where}`, 9.5, { gray: MUTED, after: 2.5 });
      t.steps.forEach((step, si) => {
        const label = `${si + 1}.`;
        font(10.5, "bold");
        ensure(lineH(10.5));
        doc.text(label, MARGIN + 2, y + lineH(10.5) * 0.8);
        para(step, 10.5, { x: MARGIN + 9, after: 1 });
      });
      if (t.tips?.length) {
        y += 1.5;
        para("Good to know", 10, { style: "bold", gray: MUTED, after: 0.5 });
        for (const tip of t.tips) {
          font(10, "normal", MUTED);
          ensure(lineH(10));
          doc.text("-", MARGIN + 2, y + lineH(10) * 0.8);
          para(tip, 10, { x: MARGIN + 6, gray: MUTED, after: 0.5 });
        }
      }
      y += 6;
    });
  });

  // Contents pages, then moved to follow the cover.
  const before = doc.getNumberOfPages();
  newPage();
  font(20, "bold");
  doc.text("Contents", MARGIN, y + 8);
  y += 16;
  const contentsStart = doc.getNumberOfPages();
  const rows: { page: number; y: number; label: string; target: number; level: 0 | 1 }[] = [];
  for (const c of contents) {
    const size = c.level === 0 ? 11 : 9.5;
    ensure(lineH(size) + (c.level === 0 ? 2 : 0));
    if (c.level === 0) y += 2;
    rows.push({ page: doc.getNumberOfPages(), y, label: c.label, target: c.page, level: c.level });
    y += lineH(size) + 0.6;
  }
  const contentsPages = doc.getNumberOfPages() - before;
  // Moving the contents pages behind the cover shifts every chapter page by their count.
  for (const r of rows) {
    const size = r.level === 0 ? 11 : 9.5;
    doc.setPage(r.page);
    font(size, r.level === 0 ? "bold" : "normal", r.level === 0 ? INK : 60);
    const x = MARGIN + (r.level === 0 ? 0 : 6);
    const label = (doc.splitTextToSize(pdfText(r.label), TEXT_W - 22 - (x - MARGIN)) as string[])[0];
    doc.text(label, x, r.y + lineH(size) * 0.8);
    doc.text(String(r.target + contentsPages), PAGE_W - MARGIN, r.y + lineH(size) * 0.8, { align: "right" });
  }
  for (let i = 0; i < contentsPages; i++) doc.movePage(contentsStart + i, 2 + i);

  // Footer on every page but the cover.
  const total = doc.getNumberOfPages();
  for (let p = 2; p <= total; p++) {
    doc.setPage(p);
    font(8.5, "normal", MUTED);
    doc.text(pdfText(`${title} - ${opts.audienceLabel}`), MARGIN, PAGE_H - 10);
    doc.text(`Page ${p} of ${total}`, PAGE_W - MARGIN, PAGE_H - 10, { align: "right" });
  }
  return doc;
}

/** File name for a role's manual, e.g. "user-manual-loan-officer.pdf". */
export function manualPdfFileName(audienceLabel: string): string {
  return `user-manual-${audienceLabel.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.pdf`;
}

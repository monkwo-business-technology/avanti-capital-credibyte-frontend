"use client";

import { appConfig } from "../app-config";
import type { BorrowerDocument } from "../domain/types";
import { api, ApiError } from "./client";
import { getToken } from "./session";

/** Where a document belongs: a borrower's KYC record, a loan application, or the signed-in borrower's own record. */
export type DocumentTarget = { kind: "borrower"; borrowerId: string } | { kind: "loan"; loanId: string } | { kind: "portal" };

function uploadPath(t: DocumentTarget): string {
  if (t.kind === "borrower") return `/borrowers/${encodeURIComponent(t.borrowerId)}/documents`;
  if (t.kind === "loan") return `/loans/${encodeURIComponent(t.loanId)}/documents`;
  return "/portal/documents";
}

function filePath(t: DocumentTarget, ownerId: string, documentId: string): string {
  const base = t.kind === "loan" ? `/loans/${encodeURIComponent(ownerId)}` : `/borrowers/${encodeURIComponent(ownerId)}`;
  return `${base}/documents/${encodeURIComponent(documentId)}/file`;
}

/** Sends the file itself (multipart `file` + metadata fields); the API stores it and records the document (TD-004). */
export function uploadDocumentFile<T>(target: DocumentTarget, file: File, fields: Record<string, string | undefined>): Promise<T> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) if (v) form.append(k, v);
  form.append("file", file, file.name);
  return api<T>(uploadPath(target), { method: "POST", body: form });
}

/** Downloads a stored document file with the session's bearer token and saves it under its original name. */
export async function downloadDocument(target: DocumentTarget, ownerId: string, doc: BorrowerDocument): Promise<void> {
  const token = getToken();
  const res = await fetch(`${appConfig.apiBaseUrl}${filePath(target, ownerId, doc.id)}`, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  if (!res.ok) throw new ApiError(res.status, res.status === 404 ? "No file is stored for this document." : "The file could not be downloaded.");
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = doc.fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

"use client";

import { appConfig } from "../app-config";
import { getToken, writeApiSession } from "./session";

/** Error returned by the API (RFC 9457 problem details). `detail` is the user-facing message. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Pages reachable without a session (sign-in and password recovery). */
export const publicPaths = ["/login", "/forgot-password", "/reset-password", "/auth/microsoft/callback"];

/** `keepSessionOn401`: a 401 means "wrong credentials" for this call (e.g. current password), not an expired session. */
type RequestOptions = { method?: string; body?: unknown; auth?: boolean; keepSessionOn401?: boolean };

/**
 * Calls the backend API. Adds the bearer token, parses JSON and turns problem responses into ApiError.
 * A 401 on an authenticated call ends the session and returns the user to the sign-in page.
 */
export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  // FormData (file uploads) sets its own multipart content type and boundary.
  const form = opts.body instanceof FormData;
  if (opts.body !== undefined && !form) headers["content-type"] = "application/json";
  const token = opts.auth === false ? null : getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  let res: Response;
  try {
    const body = opts.body === undefined ? undefined : form ? (opts.body as FormData) : JSON.stringify(opts.body);
    res = await fetch(`${appConfig.apiBaseUrl}${path}`, { method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"), headers, body });
  } catch {
    throw new ApiError(0, "The server could not be reached. Check your connection and try again.");
  }
  const text = await res.text();
  const data = text ? safeJson(text) : null;
  if (!res.ok) {
    const problem = data && typeof data === "object" && "detail" in data ? String((data as { detail: unknown }).detail) : "";
    const detail: string = problem || res.statusText || "Request failed.";
    if (res.status === 401 && opts.auth !== false && token && !opts.keepSessionOn401) {
      writeApiSession(null);
      if (!publicPaths.some((p) => window.location.pathname.startsWith(p))) {
        // Outside React (no router here); a full navigation also drops all in-memory state of the expired session.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign(`/login?next=${encodeURIComponent(window.location.pathname)}`);
      }
    }
    throw new ApiError(res.status, detail);
  }
  return data as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

"use client";

import { appConfig } from "../app-config";

/** True when the app talks to the NestJS backend (NEXT_PUBLIC_DATA_SOURCE=api). */
export const isApiMode = appConfig.dataSource === "api";

export type ApiSession = { token: string; userId: string; mustChangePassword?: boolean };

const apiSessionKey = `avanti.apiSession.${appConfig.env}`;
const listeners = new Set<() => void>();

export function subscribeSession(l: () => void) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export function notifySession() {
  listeners.forEach((l) => l());
}

// Cached raw value so useSyncExternalStore gets a stable snapshot between reads.
let cachedRaw: string | null = null;
let cachedSession: ApiSession | null = null;

/** API-mode session (bearer token + user id), kept for the browser tab only. */
export function readApiSession(): ApiSession | null {
  try {
    const raw = window.sessionStorage.getItem(apiSessionKey);
    if (raw !== cachedRaw) {
      cachedRaw = raw;
      cachedSession = raw ? (JSON.parse(raw) as ApiSession) : null;
    }
    return cachedSession;
  } catch {
    return null;
  }
}

export function writeApiSession(session: ApiSession | null) {
  try {
    if (session) window.sessionStorage.setItem(apiSessionKey, JSON.stringify(session));
    else window.sessionStorage.removeItem(apiSessionKey);
  } catch {
    // Storage unavailable: the session lasts for this page view only.
  }
  notifySession();
}

export function getToken(): string | null {
  return readApiSession()?.token ?? null;
}

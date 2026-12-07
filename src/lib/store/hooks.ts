"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useToast } from "@credigit/web-ui";

import { DomainError, formatMoney, hasPermission, lookupLabel, roleOf, type CommandResult, type Ctx } from "../domain/commands";
import type { Db, LookupCategory, Minor } from "../domain/types";
import { appConfig } from "../app-config";
import { dbStore, type SnapshotStatus } from "./store";
import { isApiMode, notifySession, readApiSession, subscribeSession, writeApiSession, type ApiSession } from "../api/session";
import { dataSource } from "./data-source";
import type { CommandArgs, CommandName, CommandReturn } from "../domain/registry";

const noopSubscribe = () => () => {};

/** Current database snapshot (re-renders on every committed command). Client-only. */
export function useDb(): Db {
  return useSyncExternalStore(dbStore.subscribe, dbStore.getSnapshot, dbStore.getSnapshot);
}

// -- Session --------------------------------------------------------------------
// mock: the persona's user id in localStorage. api: bearer token + user id in sessionStorage (see lib/api/session).

function readMockSession(): string | null {
  try {
    return window.localStorage.getItem(appConfig.sessionKey);
  } catch {
    return null;
  }
}

function readSession(): string | null {
  return isApiMode ? (readApiSession()?.userId ?? null) : readMockSession();
}

/** Mock mode: sign in as a demo persona (or sign out with null). */
export function setSessionUser(userId: string | null) {
  if (isApiMode) {
    if (!userId) signOut();
    return;
  }
  try {
    if (userId) window.localStorage.setItem(appConfig.sessionKey, userId);
    else window.localStorage.removeItem(appConfig.sessionKey);
  } catch {
    // ignore storage errors
  }
  notifySession();
}

/** API mode: stores the session returned by a sign-in endpoint and loads the server snapshot. */
export function setApiSession(session: ApiSession) {
  writeApiSession(session);
  dbStore.clear();
}

/** Ends the session in either mode. */
export function signOut() {
  if (isApiMode) {
    writeApiSession(null);
    dbStore.clear();
  } else {
    setSessionUser(null);
  }
}

/** Signed-in user id; `undefined` during server rendering. */
export function useSessionUserId(): string | null | undefined {
  return useSyncExternalStore(subscribeSession, readSession, () => undefined);
}

/** Whether the server snapshot is loaded (always "ready" in mock mode). */
export function useSnapshotStatus(): { status: SnapshotStatus; error: string | null } {
  const status = useSyncExternalStore(dbStore.subscribe, dbStore.getStatus, () => "idle" as SnapshotStatus);
  return { status, error: dbStore.getError() };
}

// -- Navigation layout preference (per browser) ----------------------------------

export type NavLayout = "side" | "top";
const navListeners = new Set<() => void>();
const navKey = `avanti.navLayout.${appConfig.env}`;

function readNavLayout(): NavLayout {
  try {
    return window.localStorage.getItem(navKey) === "top" ? "top" : "side";
  } catch {
    return "side";
  }
}

function subscribeNav(l: () => void) {
  navListeners.add(l);
  return () => {
    navListeners.delete(l);
  };
}

/** Side (vertical) or top (horizontal) navigation, remembered in this browser. */
export function useNavLayout(): [NavLayout, (layout: NavLayout) => void] {
  const layout = useSyncExternalStore(subscribeNav, readNavLayout, (): NavLayout => "side");
  const set = useCallback((next: NavLayout) => {
    try {
      window.localStorage.setItem(navKey, next);
    } catch {
      // Storage unavailable: the choice applies for this page view only.
    }
    navListeners.forEach((l) => l());
  }, []);
  return [layout, set];
}

export function useIsClient(): boolean {
  return useSyncExternalStore(noopSubscribe, () => true, () => false);
}

export function useCurrentUser() {
  const db = useDb();
  const userId = useSessionUserId();
  const user = db.users.find((u) => u.id === userId);
  const role = user ? roleOf(db, user) : undefined;
  const can = useCallback((permission: string) => (user ? hasPermission(db, user, permission) : false), [db, user]);
  return { user, role, can };
}

// -- Formatting -------------------------------------------------------------------

export type Formatters = ReturnType<typeof useFormat>;

export function useFormat() {
  const db = useDb();
  const config = db.config;
  return useMemo(() => {
    const { locale, minorUnits, currencySymbol } = config.settings;
    const dateFmt = new Intl.DateTimeFormat(locale, { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
    const dateTimeFmt = new Intl.DateTimeFormat(locale, { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
    return {
      money: (minor: Minor | undefined | null) => (minor === undefined || minor === null ? "—" : formatMoney(config, minor)),
      compact: (minor: Minor) => `${currencySymbol}${new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 1 }).format(minor / 10 ** minorUnits)}`,
      major: (minor: Minor) => minor / 10 ** minorUnits,
      toMinor: (major: number) => Math.round(major * 10 ** minorUnits),
      date: (iso: string | undefined) => (iso ? dateFmt.format(new Date(iso.length === 10 ? `${iso}T00:00:00Z` : iso)) : "—"),
      dateTime: (iso: string | undefined) => (iso ? dateTimeFmt.format(new Date(iso)) : "—"),
      lookup: (category: LookupCategory, code: string | undefined) => lookupLabel(config, category, code),
      options: (category: LookupCategory, includeInactive = false) =>
        config.lookups[category].filter((l) => includeInactive || l.status === "ACTIVE").map((l) => ({ value: l.code, label: l.label })),
      percent: (v: number) => `${v.toLocaleString(locale, { maximumFractionDigits: 2 })}%`,
      currencySymbol,
      currencyCode: config.settings.currencyCode,
      businessDate: config.settings.businessDate,
    };
  }, [config]);
}

// -- Commands -----------------------------------------------------------------------

function isResult(x: unknown): x is CommandResult {
  return !!x && typeof x === "object" && "message" in x;
}

/**
 * Runs a command as the signed-in user and reports the outcome with a toast.
 * Returns the result, or null when the command was refused.
 */
export function useCommand() {
  const { user } = useCurrentUser();
  const { toast } = useToast();
  return useCallback(
    <T,>(fn: (ctx: Ctx) => T, opts: { success?: string; silent?: boolean } = {}): T | null => {
      if (!user) return null;
      try {
        const result = dbStore.exec(user, fn);
        if (!opts.silent) {
          const pending = isResult(result) && !!result.pending;
          const description = opts.success ?? (isResult(result) ? result.message : "Saved.");
          toast({ title: pending ? "Submitted for checker approval" : "Done", description, tone: pending ? "info" : "success" });
        }
        return result;
      } catch (error) {
        const description = error instanceof DomainError || error instanceof Error ? error.message : String(error);
        toast({ title: "Action not completed", description, tone: "danger" });
        return null;
      }
    },
    [user, toast],
  );
}

/** Runs a command and throws on refusal (for ConfirmDialog, which shows the error inline). */
export function useCommandStrict() {
  const { user } = useCurrentUser();
  const { toast } = useToast();
  return useCallback(
    <T,>(fn: (ctx: Ctx) => T): T => {
      if (!user) throw new DomainError("Not signed in.");
      const result = dbStore.exec(user, fn);
      const pending = isResult(result) && !!result.pending;
      toast({ title: pending ? "Submitted for checker approval" : "Done", description: isResult(result) ? result.message : "Saved.", tone: pending ? "info" : "success" });
      return result;
    },
    [user, toast],
  );
}

export function resetDemoData() {
  dbStore.reset();
}

// -- Named commands (works in mock and API mode) -----------------------------------------

type RunOptions = { success?: string; silent?: boolean };

/**
 * Runs a registered command by name as the signed-in user: `await run("postRepayment", [loanId, input])`.
 * Shows a toast with the outcome and resolves to the result, or null when the command was refused.
 * In API mode the data source sends it to the backend (`POST /commands/:name`).
 */
export function useRun() {
  const { user } = useCurrentUser();
  const { toast } = useToast();
  return useCallback(
    async <K extends CommandName>(name: K, args: CommandArgs<K>, opts: RunOptions = {}): Promise<CommandReturn<K> | null> => {
      if (!user) return null;
      try {
        const result = await dataSource.execute(user, name, args);
        if (!opts.silent) {
          const pending = isResult(result) && !!result.pending;
          toast({ title: pending ? "Submitted for approval" : "Done", description: opts.success ?? (isResult(result) ? result.message : "Saved."), tone: pending ? "info" : "success" });
        }
        return result;
      } catch (error) {
        toast({ title: "Action not completed", description: error instanceof Error ? error.message : String(error), tone: "danger" });
        return null;
      }
    },
    [user, toast],
  );
}

/** Like useRun but rejects with the error instead of toasting it (for dialogs that show errors inline). */
export function useRunStrict() {
  const { user } = useCurrentUser();
  const { toast } = useToast();
  return useCallback(
    async <K extends CommandName>(name: K, args: CommandArgs<K>): Promise<CommandReturn<K>> => {
      if (!user) throw new DomainError("Not signed in.");
      const result = await dataSource.execute(user, name, args);
      const pending = isResult(result) && !!result.pending;
      toast({ title: pending ? "Submitted for approval" : "Done", description: isResult(result) ? result.message : "Saved.", tone: pending ? "info" : "success" });
      return result;
    },
    [user, toast],
  );
}

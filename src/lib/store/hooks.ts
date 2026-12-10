"use client";

import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useToast } from "@credigit/web-ui";

import { DomainError, formatMoney, hasPermission, isLookupEffective, lookupLabel, roleOf, type CommandResult } from "../domain/commands";
import type { Db, LookupCategory, Minor } from "../domain/types";
import { appConfig } from "../app-config";
import { dbStore, type SnapshotStatus } from "./store";
import { readApiSession, subscribeSession, writeApiSession, type ApiSession } from "../api/session";
import { executeCommand } from "./data-source";
import { uploadDocumentFile, type DocumentTarget } from "../api/documents";
import type { CommandArgs, CommandName, CommandReturn } from "../domain/registry";

const noopSubscribe = () => () => {};

/** Current database snapshot (re-renders on every committed command). Client-only. */
export function useDb(): Db {
  return useSyncExternalStore(dbStore.subscribe, dbStore.getSnapshot, dbStore.getSnapshot);
}

// -- Session --------------------------------------------------------------------
// Bearer token + user id in sessionStorage (see lib/api/session).

function readSession(): string | null {
  return readApiSession()?.userId ?? null;
}

/** Stores the session returned by a sign-in endpoint and loads the server snapshot. */
export function setApiSession(session: ApiSession) {
  writeApiSession(session);
  dbStore.clear();
}

/** Ends the session. */
export function signOut() {
  writeApiSession(null);
  dbStore.clear();
}

/** Signed-in user id; `undefined` during server rendering. */
export function useSessionUserId(): string | null | undefined {
  return useSyncExternalStore(subscribeSession, readSession, () => undefined);
}

/** Whether the server snapshot is loaded. */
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
        config.lookups[category].filter((l) => includeInactive || isLookupEffective(config, l)).map((l) => ({ value: l.code, label: l.label })),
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

// -- Named commands -----------------------------------------------------------------------

type RunOptions = { success?: string; silent?: boolean };

/**
 * Runs a registered command by name as the signed-in user: `await run("postRepayment", [loanId, input])`.
 * Shows a toast with the outcome and resolves to the result, or null when the command was refused.
 * The command runs on the backend (`POST /commands/:name`).
 */
export function useRun() {
  const { user } = useCurrentUser();
  const { toast } = useToast();
  return useCallback(
    async <K extends CommandName>(name: K, args: CommandArgs<K>, opts: RunOptions = {}): Promise<CommandReturn<K> | null> => {
      if (!user) return null;
      try {
        const result = await executeCommand(name, args);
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

/**
 * Uploads a KYC / loan document: the file itself is sent and stored (TD-004). Toasts like useRun and resolves to
 * the result, or null when refused.
 */
export function useUploadDocument() {
  const { user } = useCurrentUser();
  const { toast } = useToast();
  return useCallback(
    async (target: DocumentTarget, file: File, fields: { typeCode: string; expiresOn?: string }, opts: RunOptions = {}): Promise<CommandResult | null> => {
      if (!user) return null;
      try {
        let result: CommandResult;
        try {
          result = await uploadDocumentFile<CommandResult>(target, file, fields);
        } finally {
          await dbStore.refresh();
        }
        if (!opts.silent) toast({ title: "Done", description: opts.success ?? result.message, tone: "success" });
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
      const result = await executeCommand(name, args);
      const pending = isResult(result) && !!result.pending;
      toast({ title: pending ? "Submitted for approval" : "Done", description: isResult(result) ? result.message : "Saved.", tone: pending ? "info" : "success" });
      return result;
    },
    [user, toast],
  );
}

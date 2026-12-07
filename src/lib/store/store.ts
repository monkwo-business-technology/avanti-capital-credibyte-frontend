"use client";

import { DomainError, type CommandResult, type Ctx } from "../domain/commands";
import type { Db, User } from "../domain/types";
import { emptyDb, seedDb } from "../mock/seed-data";
import { api } from "../api/client";
import { isApiMode } from "../api/session";
import { appConfig } from "../app-config";

type Listener = () => void;
export type SnapshotStatus = "idle" | "loading" | "ready" | "error";

/**
 * Client-side data store.
 * - mock: the browser holds the database; commands run against a draft copy and are committed atomically
 *   (blocked attempts are kept in the audit trail even when the command fails). Persisted in localStorage.
 * - api: the state is the snapshot served by the backend (GET /snapshot), refreshed after every command and
 *   when the server's snapshot version changes. Nothing is persisted in the browser.
 */
class DbStore {
  private state: Db | null = null;
  private placeholder: Db | null = null;
  private listeners = new Set<Listener>();
  private status: SnapshotStatus = "idle";
  private statusError: string | null = null;
  private version: string | null = null;
  private inflight: Promise<void> | null = null;

  private load(): Db {
    if (this.state) return this.state;
    try {
      const raw = window.localStorage.getItem(appConfig.storageKey);
      if (raw) {
        this.state = JSON.parse(raw) as Db;
        return this.state;
      }
    } catch {
      // Storage unavailable or corrupt: fall back to fresh demo data.
    }
    this.state = seedDb();
    this.persist();
    return this.state;
  }

  private persist() {
    if (isApiMode) return;
    try {
      window.localStorage.setItem(appConfig.storageKey, JSON.stringify(this.state));
    } catch {
      // Ignore quota / private-mode errors; the in-memory state stays authoritative.
    }
  }

  getSnapshot = (): Db => {
    if (!isApiMode) return this.load();
    // Until the first snapshot arrives the frame shows a spinner; an empty model keeps types sound meanwhile.
    if (this.state) return this.state;
    this.placeholder ??= emptyDb("1970-01-01");
    return this.placeholder;
  };

  getStatus = (): SnapshotStatus => (isApiMode ? this.status : "ready");
  getError = (): string | null => this.statusError;

  subscribe = (listener: Listener) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private emit() {
    this.listeners.forEach((l) => l());
  }

  private commit(next: Db) {
    this.state = next;
    this.persist();
    this.emit();
  }

  exec<T = CommandResult>(actor: User, fn: (ctx: Ctx) => T): T {
    if (isApiMode) throw new DomainError("Commands run on the server in API mode.");
    const current = this.load();
    const draft = structuredClone(current);
    const ctx: Ctx = { db: draft, actor, now: new Date().toISOString(), blocked: [] };
    try {
      const result = fn(ctx);
      this.commit(draft);
      return result;
    } catch (error) {
      if (ctx.blocked.length) {
        const withAudit = structuredClone(current);
        withAudit.audit.unshift(...[...ctx.blocked].reverse());
        this.commit(withAudit);
      }
      if (error instanceof DomainError) throw error;
      throw new DomainError(error instanceof Error ? error.message : String(error));
    }
  }

  reset() {
    if (isApiMode) return;
    this.commit(seedDb());
  }

  // -- API mode -------------------------------------------------------------------------

  /** Loads the server snapshot (once; concurrent callers share the request). */
  ensureLoaded(): Promise<void> {
    if (!isApiMode || this.status === "ready") return Promise.resolve();
    return this.refresh();
  }

  /** Fetches the latest snapshot from the server. */
  refresh(): Promise<void> {
    if (this.inflight) return this.inflight;
    if (!this.state) {
      this.status = "loading";
      this.emit();
    }
    this.inflight = (async () => {
      try {
        const [db, version] = await Promise.all([api<Db>("/snapshot"), api<{ version: string }>("/snapshot/version")]);
        this.state = db;
        this.version = version.version;
        this.status = "ready";
        this.statusError = null;
      } catch (e) {
        if (!this.state) this.status = "error";
        this.statusError = e instanceof Error ? e.message : String(e);
      } finally {
        this.inflight = null;
        this.emit();
      }
    })();
    return this.inflight;
  }

  /** Polls the server's snapshot version and refreshes when it changes. Returns a stop function. */
  startPolling(): () => void {
    if (!isApiMode || !(appConfig.snapshotPollMs > 0)) return () => {};
    const timer = window.setInterval(async () => {
      if (this.status !== "ready" || this.inflight) return;
      try {
        const { version } = await api<{ version: string }>("/snapshot/version");
        if (version !== this.version) await this.refresh();
      } catch {
        // Transient errors are retried on the next tick; a 401 ends the session in the API client.
      }
    }, appConfig.snapshotPollMs);
    return () => window.clearInterval(timer);
  }

  /** Forgets the server snapshot (sign out). */
  clear() {
    if (!isApiMode) return;
    this.state = null;
    this.version = null;
    this.status = "idle";
    this.statusError = null;
    this.emit();
  }
}

export const dbStore = new DbStore();

"use client";

import type { Config, Db } from "../domain/types";
import { api } from "../api/client";
import { appConfig } from "../app-config";

type Listener = () => void;

/**
 * Empty model shown (behind a spinner) until the first snapshot arrives. It carries no configuration values: every
 * setting, lookup and rule comes from the server, so nothing here may be displayed or used as policy.
 */
function placeholderDb(): Db {
  const config = {
    settings: { institutionName: "", currencyCode: "", currencySymbol: "", minorUnits: 0, roundingMode: "HALF_UP", locale: "und", businessDate: "", borrowerRefPrefix: "", loanRefPrefix: "", minReasonLength: 0 },
    lookups: {} as Config["lookups"],
    agingBuckets: [],
    workflows: [],
    rules: [],
    kycRequirements: [],
    bureauProfiles: [],
  } satisfies Config;
  return { config, roles: [], users: [], products: [], borrowers: [], bureauReports: [], loans: [], requests: [], audit: [], seq: {}, investors: [], investments: [], placements: [], financeEntries: [], fixedAssets: [] };
}

export type SnapshotStatus = "idle" | "loading" | "ready" | "error";

/**
 * Client-side read model: the snapshot served by the backend (GET /snapshot) for the signed-in user, refreshed
 * after every command and when the server's snapshot version changes. Nothing is persisted in the browser.
 */
class DbStore {
  private state: Db | null = null;
  private placeholder: Db | null = null;
  private listeners = new Set<Listener>();
  private status: SnapshotStatus = "idle";
  private statusError: string | null = null;
  private version: string | null = null;
  private inflight: Promise<void> | null = null;

  getSnapshot = (): Db => {
    // Until the first snapshot arrives the frame shows a spinner; an empty model keeps types sound meanwhile.
    if (this.state) return this.state;
    this.placeholder ??= placeholderDb();
    return this.placeholder;
  };

  getStatus = (): SnapshotStatus => this.status;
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

  /** Loads the server snapshot (once; concurrent callers share the request). */
  ensureLoaded(): Promise<void> {
    if (this.status === "ready") return Promise.resolve();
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
    if (!(appConfig.snapshotPollMs > 0)) return () => {};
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
    this.state = null;
    this.version = null;
    this.status = "idle";
    this.statusError = null;
    this.emit();
  }
}

export const dbStore = new DbStore();

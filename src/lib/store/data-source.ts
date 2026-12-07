"use client";

import { api } from "../api/client";
import { isApiMode } from "../api/session";
import { executeCommand, type CommandArgs, type CommandName, type CommandReturn } from "../domain/registry";
import type { User } from "../domain/types";
import { dbStore } from "./store";

/** Where commands run: the in-browser store (mock) or the backend API (api). */
export type DataSource = {
  execute<K extends CommandName>(user: User, name: K, args: CommandArgs<K>): Promise<CommandReturn<K>>;
};

export const mockDataSource: DataSource = {
  async execute(user, name, args) {
    return dbStore.exec(user, (ctx) => executeCommand(ctx, name, args));
  },
};

/** Sends the command to the backend (which runs the same registry entry as the signed-in user), then refreshes. */
export const apiDataSource: DataSource = {
  async execute(_user, name, args) {
    try {
      return await api<CommandReturn<typeof name>>(`/commands/${encodeURIComponent(name)}`, { method: "POST", body: { args } });
    } finally {
      // Refused commands can still change server state (blocked attempts are audited), so always refresh.
      await dbStore.refresh();
    }
  },
};

/** Active data source, selected by NEXT_PUBLIC_DATA_SOURCE. */
export const dataSource: DataSource = isApiMode ? apiDataSource : mockDataSource;

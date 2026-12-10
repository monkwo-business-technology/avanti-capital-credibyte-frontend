"use client";

import { api } from "../api/client";
import type { CommandArgs, CommandName, CommandReturn } from "../domain/registry";
import { dbStore } from "./store";

/**
 * Runs a registered command on the backend (`POST /commands/:name`), which executes the same registry entry as the
 * signed-in user, then refreshes the snapshot.
 */
export async function executeCommand<K extends CommandName>(name: K, args: CommandArgs<K>): Promise<CommandReturn<K>> {
  try {
    return await api<CommandReturn<K>>(`/commands/${encodeURIComponent(name)}`, { method: "POST", body: { args } });
  } finally {
    // Refused commands can still change server state (blocked attempts are audited), so always refresh.
    await dbStore.refresh();
  }
}

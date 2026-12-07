/** Environment-driven application settings (env/local.env, env/test.env). No business values live here. */
const env = process.env.NEXT_PUBLIC_APP_ENV ?? "local";

export const appConfig = {
  env,
  envLabel: process.env.NEXT_PUBLIC_APP_ENV_LABEL ?? "Local",
  dataSource: process.env.NEXT_PUBLIC_DATA_SOURCE ?? "mock",
  apiBaseUrl: process.env.NEXT_PUBLIC_API_BASE_URL ?? "",
  storageKey: `avanti.db.v2.${env}`,
  sessionKey: `avanti.session.${env}`,
  /** How often (ms) the API snapshot version is checked for changes made by other users; 0 disables polling. */
  snapshotPollMs: Number(process.env.NEXT_PUBLIC_SNAPSHOT_POLL_MS ?? 0) || 0,
};

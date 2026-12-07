"use client";

import type { User } from "../domain/types";
import type { PasswordPolicy } from "../ui/password-policy";
import { api } from "./client";
import { writeApiSession } from "./session";

export type AuthConfig = {
  localEnabled: boolean;
  microsoftEnabled: boolean;
  microsoft: { tenantId: string; clientId: string; authority: string } | null;
  demoPersonas: boolean;
  passwordPolicy?: PasswordPolicy;
};

export type SignInResponse = { accessToken: string; user: User; mustChangePassword?: boolean };

export const getAuthConfig = () => api<AuthConfig>("/auth/config", { auth: false });

export const getPersonas = () => api<(User & { roleName?: string })[]>("/auth/personas", { auth: false });

function startSession(res: SignInResponse): SignInResponse {
  writeApiSession({ token: res.accessToken, userId: res.user.id, mustChangePassword: !!res.mustChangePassword });
  return res;
}

export async function signInWithPassword(email: string, password: string) {
  return startSession(await api<SignInResponse>("/auth/login", { body: { email, password }, auth: false }));
}

export async function signInWithMicrosoftToken(idToken: string) {
  return startSession(await api<SignInResponse>("/auth/microsoft", { body: { idToken }, auth: false }));
}

export async function signInAsDemoPersona(userId: string) {
  return startSession(await api<SignInResponse>("/auth/login-demo", { body: { userId }, auth: false }));
}

export async function changePassword(currentPassword: string, newPassword: string) {
  return api<{ message?: string }>("/auth/change-password", { body: { currentPassword, newPassword }, keepSessionOn401: true });
}

/** Path of the MSAL redirect-bridge page; register `<origin>` + this path as the SPA redirect URI. */
export const MICROSOFT_CALLBACK_PATH = "/auth/microsoft/callback";

/**
 * Opens the Microsoft (Entra ID) sign-in popup and returns the ID token. MSAL is loaded on demand so the
 * library only ships to users who choose Microsoft sign-in.
 */
export async function acquireMicrosoftIdToken(config: NonNullable<AuthConfig["microsoft"]>): Promise<string> {
  const { PublicClientApplication } = await import("@azure/msal-browser");
  const pca = new PublicClientApplication({
    auth: { clientId: config.clientId, authority: config.authority, redirectUri: `${window.location.origin}${MICROSOFT_CALLBACK_PATH}` },
    cache: { cacheLocation: "sessionStorage" },
  });
  await pca.initialize();
  const result = await pca.loginPopup({ scopes: ["openid", "profile", "email"], prompt: "select_account" });
  if (!result.idToken) throw new Error("Microsoft did not return an ID token.");
  return result.idToken;
}

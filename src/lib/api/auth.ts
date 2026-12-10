"use client";

import type { Role, User } from "../domain/types";
import type { PasswordPolicy } from "../ui/password-policy";
import { api } from "./client";
import { readApiSession, writeApiSession } from "./session";

export type AuthConfig = {
  localEnabled: boolean;
  microsoftEnabled: boolean;
  microsoft: { tenantId: string; clientId: string; authority: string } | null;
  passwordPolicy?: PasswordPolicy;
};

/** A signed-in session as returned by the sign-in endpoints. */
export type SessionResponse = {
  accessToken: string;
  user: User;
  role?: Role;
  permissions?: string[];
  mustChangePassword?: boolean;
  mfaSetupRequired?: boolean;
};

/** Password sign-in either opens a session or asks for the second factor. */
export type SignInResponse = SessionResponse | { mfaRequired: true; mfaToken: string };

export const needsSecondFactor = (r: SignInResponse): r is { mfaRequired: true; mfaToken: string } => "mfaRequired" in r && r.mfaRequired;

export type Me = { user: User; role?: Role; permissions: string[]; mustChangePassword: boolean; mfaEnabled: boolean; mfaSetupRequired: boolean };

export const getAuthConfig = () => api<AuthConfig>("/auth/config", { auth: false });

export const getMe = () => api<Me>("/auth/me", { keepSessionOn401: true });

function startSession(res: SessionResponse): SessionResponse {
  writeApiSession({ token: res.accessToken, userId: res.user.id, mustChangePassword: !!res.mustChangePassword, mfaSetupRequired: !!res.mfaSetupRequired });
  return res;
}

/** Replaces the token (and setup flags) of the current session, e.g. after a first-sign-in step. */
function updateSession(patch: { accessToken?: string; mustChangePassword?: boolean; mfaSetupRequired?: boolean }) {
  const session = readApiSession();
  if (!session) return;
  writeApiSession({
    ...session,
    token: patch.accessToken ?? session.token,
    mustChangePassword: patch.mustChangePassword ?? session.mustChangePassword,
    mfaSetupRequired: patch.mfaSetupRequired ?? session.mfaSetupRequired,
  });
}

export async function signInWithPassword(email: string, password: string): Promise<SignInResponse> {
  const res = await api<SignInResponse>("/auth/login", { body: { email, password }, auth: false });
  return needsSecondFactor(res) ? res : startSession(res);
}

/** Completes a password sign-in with a 6-digit authenticator code or a recovery code. */
export async function verifySecondFactor(mfaToken: string, code: string) {
  return startSession(await api<SessionResponse>("/auth/mfa/verify", { body: { mfaToken, code }, auth: false }));
}

export async function signInWithMicrosoftToken(idToken: string) {
  return startSession(await api<SessionResponse>("/auth/microsoft", { body: { idToken }, auth: false }));
}

export async function changePassword(currentPassword: string, newPassword: string) {
  const res = await api<Partial<SessionResponse> & { message?: string }>("/auth/change-password", { body: { currentPassword, newPassword }, keepSessionOn401: true });
  updateSession({ accessToken: res.accessToken, mustChangePassword: false, mfaSetupRequired: res.mfaSetupRequired });
  return res;
}

// -- Two-factor authentication ---------------------------------------------------------------------

/** Starts authenticator enrolment: a new secret and its otpauth:// URI (shown as a QR code). */
export const startMfaSetup = () => api<{ secret: string; otpauthUrl: string }>("/auth/mfa/setup", { method: "POST", body: {} });

/** Confirms enrolment with a code from the app; returns the one-time recovery codes. */
export async function enableMfa(code: string) {
  const res = await api<{ recoveryCodes: string[]; accessToken?: string }>("/auth/mfa/enable", { body: { code }, keepSessionOn401: true });
  updateSession({ accessToken: res.accessToken, mfaSetupRequired: false });
  return res;
}

export const regenerateRecoveryCodes = (code: string) => api<{ recoveryCodes: string[] }>("/auth/mfa/recovery-codes", { body: { code }, keepSessionOn401: true });

export const disableMfa = (password: string, code: string) => api<{ message?: string }>("/auth/mfa/disable", { body: { password, code }, keepSessionOn401: true });

/** Administrator: clears a user's authenticator so they enrol again at next sign-in. */
export const resetUserMfa = (userId: string, reason: string) => api<{ message?: string }>(`/users/${encodeURIComponent(userId)}/mfa/reset`, { body: { reason } });

// -- Forgotten password ------------------------------------------------------------------------------

export const requestPasswordReset = (email: string) => api<{ message: string }>("/auth/password/forgot", { body: { email }, auth: false });

export const resetPassword = (token: string, newPassword: string) => api<{ message: string }>("/auth/password/reset", { body: { token, newPassword }, auth: false });

// -- Microsoft --------------------------------------------------------------------------------------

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

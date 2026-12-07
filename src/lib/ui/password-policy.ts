import type { PasswordRule } from "@credigit/web-ui";

/** Password policy as published by the backend (`GET /auth/config` → passwordPolicy, from the auth.password.* business rules). */
export type PasswordPolicy = {
  minLength?: number;
  requireUppercase?: boolean;
  requireLowercase?: boolean;
  requireNumber?: boolean;
  requireSymbol?: boolean;
};

/** Builds the password checklist from the server policy so the UI shows exactly what the server enforces. */
export function passwordRulesFromPolicy(policy: PasswordPolicy): PasswordRule[] {
  const rules: PasswordRule[] = [];
  const min = policy.minLength;
  if (typeof min === "number") rules.push({ id: "length", label: `At least ${min} characters`, test: (v) => v.length >= min });
  if (policy.requireUppercase) rules.push({ id: "upper", label: "An uppercase letter", test: (v) => /[A-Z]/.test(v) });
  if (policy.requireLowercase) rules.push({ id: "lower", label: "A lowercase letter", test: (v) => /[a-z]/.test(v) });
  if (policy.requireNumber) rules.push({ id: "number", label: "A number", test: (v) => /\d/.test(v) });
  if (policy.requireSymbol) rules.push({ id: "symbol", label: "A symbol (e.g. ! @ # ?)", test: (v) => /[^A-Za-z0-9]/.test(v) });
  return rules;
}

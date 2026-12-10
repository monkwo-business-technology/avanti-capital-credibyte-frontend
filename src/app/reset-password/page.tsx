"use client";

import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { KeyRound } from "lucide-react";
import { Alert, AuthCard, Band, Button, Field, Form, Logo, PasswordInput, PasswordStrength, Spinner, TextLink, evaluatePassword } from "@credigit/web-ui";

import { getAuthConfig, resetPassword } from "@/lib/api/auth";
import { useIsClient } from "@/lib/store/hooks";
import { passwordRulesFromPolicy, type PasswordPolicy } from "@/lib/ui/password-policy";

/** Sets a new password from the emailed reset link (`/reset-password?token=…`). */
export default function ResetPasswordPage() {
  const isClient = useIsClient();
  if (!isClient) {
    return (
      <div className="grid min-h-screen place-items-center bg-bg">
        <Spinner size="large" />
      </div>
    );
  }
  return <ResetPasswordForm />;
}

function ResetPasswordForm() {
  const [token] = useState(() => new URLSearchParams(window.location.search).get("token") ?? "");
  const [policy, setPolicy] = useState<PasswordPolicy | null>(null);
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // Keep the one-time token out of the address bar (history, screen sharing) once it has been read.
    window.history.replaceState(null, "", window.location.pathname);
    getAuthConfig()
      .then((c) => setPolicy(c.passwordPolicy ?? {}))
      .catch((e: unknown) => {
        setPolicy({});
        setError(e instanceof Error ? e.message : String(e));
      });
  }, []);

  const rules = useMemo(() => (policy ? passwordRulesFromPolicy(policy) : []), [policy]);
  const valid = evaluatePassword(next, rules).valid;

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    if (!valid) return setError("The new password does not meet the password policy.");
    if (next !== confirm) return setError("The new passwords do not match.");
    setBusy(true);
    try {
      setDone((await resetPassword(token, next)).message);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Band theme="light" spacing="large" className="min-h-screen" background="radial">
      <AuthCard logo={<Logo />} icon={<KeyRound className="size-6" />} title="Choose a new password" back={{ label: "Back to sign in", href: "/login" }} linkComponent={Link} size="medium">
        {!token ? (
          <Alert tone="danger">
            This reset link is incomplete. Request a new one from{" "}
            <TextLink as={Link} href="/forgot-password">
              Forgot password
            </TextLink>
            .
          </Alert>
        ) : done ? (
          <div className="flex flex-col gap-4">
            <Alert tone="success">{done}</Alert>
            <Button as={Link} href="/login" fullWidth>
              Sign in
            </Button>
          </div>
        ) : !policy ? (
          <div className="grid place-items-center py-6">
            <Spinner label="Loading password policy" />
          </div>
        ) : (
          <Form onSubmit={submit} spacing="small">
            {error && <Alert tone="danger">{error}</Alert>}
            <Field label="New password" required>
              <PasswordInput autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} />
            </Field>
            <PasswordStrength value={next} rules={rules} />
            <Field label="Confirm new password" required error={confirm && confirm !== next ? "Passwords do not match." : undefined}>
              <PasswordInput autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
            </Field>
            <Button type="submit" fullWidth loading={busy} disabled={!valid || next !== confirm}>
              Save new password
            </Button>
          </Form>
        )}
      </AuthCard>
    </Band>
  );
}

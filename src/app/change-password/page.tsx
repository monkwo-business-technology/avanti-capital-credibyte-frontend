"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { KeyRound } from "lucide-react";
import { Alert, AuthCard, Band, Button, Field, Form, Logo, PasswordInput, PasswordStrength, Spinner, evaluatePassword } from "@credigit/web-ui";

import { changePassword, getAuthConfig } from "@/lib/api/auth";
import { isApiMode, readApiSession, writeApiSession } from "@/lib/api/session";
import { useIsClient, useSessionUserId } from "@/lib/store/hooks";
import { passwordRulesFromPolicy, type PasswordPolicy } from "@/lib/ui/password-policy";

export default function ChangePasswordPage() {
  const isClient = useIsClient();
  const userId = useSessionUserId();
  const router = useRouter();
  useEffect(() => {
    if (isClient && userId === null) router.replace("/login");
  }, [isClient, userId, router]);
  if (!isClient || !userId) {
    return (
      <div className="grid min-h-screen place-items-center bg-bg">
        <Spinner size="large" />
      </div>
    );
  }
  return isApiMode ? <ChangePasswordForm /> : <MockNotice />;
}

function MockNotice() {
  return (
    <Band theme="light" spacing="large" className="min-h-screen">
      <AuthCard logo={<Logo />} icon={<KeyRound className="size-6" />} title="Change password" back={{ label: "Back to dashboard", href: "/" }}>
        <Alert tone="info">Passwords are managed by the server. This demo runs on in-browser data, so there is no password to change.</Alert>
      </AuthCard>
    </Band>
  );
}

function ChangePasswordForm() {
  const router = useRouter();
  const [policy, setPolicy] = useState<PasswordPolicy | null>(null);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const forced = !!readApiSession()?.mustChangePassword;

  useEffect(() => {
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
      await changePassword(current, next);
      const session = readApiSession();
      if (session) writeApiSession({ ...session, mustChangePassword: false });
      router.replace(new URLSearchParams(window.location.search).get("next") ?? "/");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Band theme="light" spacing="large" className="min-h-screen" background="radial">
      <AuthCard
        logo={<Logo />}
        icon={<KeyRound className="size-6" />}
        title={forced ? "Set a new password" : "Change password"}
        description={forced ? "Your password was issued by an administrator. Choose your own password to continue." : "Enter your current password and choose a new one."}
        back={forced ? undefined : { label: "Back to dashboard", href: "/" }}
        size="medium"
      >
        {!policy ? (
          <div className="grid place-items-center py-6">
            <Spinner label="Loading password policy" />
          </div>
        ) : (
          <Form onSubmit={submit} spacing="small">
            {error && <Alert tone="danger">{error}</Alert>}
            <Field label="Current password" required>
              <PasswordInput autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
            </Field>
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

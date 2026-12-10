"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { KeyRound, ShieldCheck } from "lucide-react";
import { Alert, AuthCard, Badge, Band, Button, CodeInput, Field, Form, Logo, PasswordInput, Spinner } from "@credigit/web-ui";

import { MfaEnrolment, RecoveryCodes } from "@/components/auth/mfa-enrolment";
import { api } from "@/lib/api/client";
import { disableMfa, getMe, regenerateRecoveryCodes, type Me } from "@/lib/api/auth";
import { pendingSignInStep } from "@/lib/api/session";
import type { BusinessRule } from "@/lib/domain/types";
import { useIsClient, useSessionUserId } from "@/lib/store/hooks";

/** Whether two-factor authentication is mandatory (business rule `auth.mfa.enforced`); unknown counts as mandatory. */
async function loadMfaEnforced(): Promise<boolean> {
  try {
    const rules = await api<BusinessRule[]>("/rules", { keepSessionOn401: true });
    const rule = rules.find((r) => r.key === "auth.mfa.enforced");
    return rule ? rule.value !== false : true;
  } catch {
    return true;
  }
}

/** Account security for the signed-in user: password and two-factor authentication. */
export default function AccountSecurityPage() {
  const isClient = useIsClient();
  const userId = useSessionUserId();
  const router = useRouter();
  useEffect(() => {
    if (!isClient) return;
    if (userId === null) router.replace("/login?next=/account/security");
    else {
      const step = pendingSignInStep();
      if (step) router.replace(`${step}?next=/account/security`);
    }
  }, [isClient, userId, router]);
  if (!isClient || !userId || pendingSignInStep()) {
    return (
      <div className="grid min-h-screen place-items-center bg-bg">
        <Spinner size="large" />
      </div>
    );
  }
  return <Security />;
}

type Panel = "overview" | "enrol" | "codes" | "disable";

function Security() {
  const [me, setMe] = useState<Me | null>(null);
  const [enforced, setEnforced] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>("overview");
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    Promise.all([getMe(), loadMfaEnforced()])
      .then(([m, e]) => {
        setMe(m);
        setEnforced(e);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);
  useEffect(load, [load]);

  const back = (message?: string) => {
    setNotice(message ?? null);
    setPanel("overview");
    load();
  };

  return (
    <Band theme="light" spacing="large" className="min-h-screen" background="radial">
      <AuthCard logo={<Logo />} icon={<ShieldCheck className="size-6" />} title="Account security" back={{ label: "Back", href: "/" }} linkComponent={Link} size="medium">
        {error ? (
          <Alert tone="danger">{error}</Alert>
        ) : !me ? (
          <div className="grid place-items-center py-6">
            <Spinner label="Loading account security" />
          </div>
        ) : panel === "enrol" ? (
          <MfaEnrolment onDone={() => back("Two-factor authentication is on.")} doneLabel="Done" />
        ) : panel === "codes" ? (
          <NewRecoveryCodes onDone={() => back()} onCancel={() => setPanel("overview")} />
        ) : panel === "disable" ? (
          <DisableMfa onDone={() => back("Two-factor authentication is off.")} onCancel={() => setPanel("overview")} />
        ) : (
          <div className="flex flex-col gap-6">
            {notice && <Alert tone="success">{notice}</Alert>}
            <section className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-base font-semibold text-fg">Two-factor authentication</h2>
                <Badge tone={me.mfaEnabled ? "success" : "neutral"}>{me.mfaEnabled ? "On" : "Off"}</Badge>
              </div>
              <p className="text-sm text-fg-muted">
                {me.mfaEnabled ? "Sign-in asks for a code from your authenticator app after your password." : "Add a second step to sign-in with an authenticator app."}
              </p>
              <div className="flex flex-wrap gap-2">
                {me.mfaEnabled ? (
                  <>
                    <Button size="small" variant="secondary" onClick={() => setPanel("codes")}>
                      New recovery codes
                    </Button>
                    {!enforced && (
                      <Button size="small" variant="tertiary" onClick={() => setPanel("disable")}>
                        Turn off
                      </Button>
                    )}
                  </>
                ) : (
                  <Button size="small" onClick={() => setPanel("enrol")}>
                    Set up two-factor authentication
                  </Button>
                )}
              </div>
            </section>
            <section className="flex flex-col gap-3">
              <h2 className="text-base font-semibold text-fg">Password</h2>
              <div>
                <Button as={Link} href="/change-password?next=/account/security" size="small" variant="secondary" iconBefore={<KeyRound className="size-4" />}>
                  Change password
                </Button>
              </div>
            </section>
          </div>
        )}
      </AuthCard>
    </Band>
  );
}

function NewRecoveryCodes({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (value: string) => {
    if (value.length < 6 || busy) return;
    setBusy(true);
    setError(null);
    try {
      setCodes((await regenerateRecoveryCodes(value)).recoveryCodes);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setCode("");
    } finally {
      setBusy(false);
    }
  };
  if (codes) return <RecoveryCodes codes={codes} onDone={onDone} doneLabel="Done" />;
  return (
    <Form
      onSubmit={(e: FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        void submit(code);
      }}
      spacing="small"
    >
      <p className="text-sm text-fg-muted">New codes replace all your existing recovery codes. Confirm with a code from your authenticator app.</p>
      {error && <Alert tone="danger">{error}</Alert>}
      <CodeInput value={code} onChange={setCode} onComplete={(v) => void submit(v)} invalid={!!error} disabled={busy} label="Authenticator code" autoFocus />
      <div className="flex gap-2">
        <Button type="submit" loading={busy} disabled={code.length < 6}>
          Generate new codes
        </Button>
        <Button type="button" variant="tertiary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </Form>
  );
}

function DisableMfa({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await disableMfa(password, code);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setCode("");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Form onSubmit={submit} spacing="small">
      <Alert tone="warning">Turning off two-factor authentication makes your account easier to take over. Confirm with your password and an authenticator code.</Alert>
      {error && <Alert tone="danger">{error}</Alert>}
      <Field label="Password" required>
        <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
      </Field>
      <CodeInput value={code} onChange={setCode} invalid={!!error} disabled={busy} label="Authenticator code" />
      <div className="flex gap-2">
        <Button type="submit" variant="danger" loading={busy} disabled={!password || code.length < 6}>
          Turn off
        </Button>
        <Button type="button" variant="tertiary" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </Form>
  );
}

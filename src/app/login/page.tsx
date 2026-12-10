"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ShieldCheck } from "lucide-react";
import { Alert, AuthCard, Band, Button, CodeInput, Field, Form, Input, Logo, PasswordInput, SignInCard, Spinner, TextLink } from "@credigit/web-ui";

import tenant from "@/config/tenant.json";
import { acquireMicrosoftIdToken, getAuthConfig, needsSecondFactor, signInWithMicrosoftToken, signInWithPassword, verifySecondFactor, type AuthConfig, type SessionResponse } from "@/lib/api/auth";
import { pendingSignInStep } from "@/lib/api/session";
import { appConfig } from "@/lib/app-config";
import { useIsClient, useNavLayout } from "@/lib/store/hooks";

function useQuery() {
  const [q] = useState(() => new URLSearchParams(typeof window === "undefined" ? "" : window.location.search));
  return q;
}

/** Only same-site paths are honoured as `next` targets (no open redirects). */
function safeNext(raw: string | null): string {
  return raw && raw.startsWith("/") && !raw.startsWith("//") ? raw : "/";
}

export default function LoginPage() {
  const isClient = useIsClient();
  if (!isClient) {
    return (
      <div className="grid min-h-screen place-items-center bg-bg">
        <Spinner size="large" />
      </div>
    );
  }
  return <Login />;
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <Band theme="light" spacing="large" className="min-h-screen" background="radial" containerSize="medium">
      <div className="mx-auto max-w-2xl">{children}</div>
    </Band>
  );
}

function Login() {
  const router = useRouter();
  const query = useQuery();
  const [, setNavLayout] = useNavLayout();
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"password" | "microsoft" | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [mfaToken, setMfaToken] = useState<string | null>(null);

  useEffect(() => {
    const layout = query.get("layout");
    if (layout === "top" || layout === "side") setNavLayout(layout);
    getAuthConfig()
      .then(setConfig)
      .catch((e: unknown) => setConfigError(e instanceof Error ? e.message : String(e)));
  }, [query, setNavLayout]);

  const next = safeNext(query.get("next"));

  /** Routes a new session to its first-sign-in step (new password, authenticator) or to the page it came from. */
  const finish = (res: SessionResponse) => {
    const step = pendingSignInStep({ token: res.accessToken, userId: res.user.id, mustChangePassword: res.mustChangePassword, mfaSetupRequired: res.mfaSetupRequired });
    router.replace(step ? `${step}?next=${encodeURIComponent(next)}` : next);
  };

  const run = async (kind: NonNullable<typeof busy>, fn: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const onPassword = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void run("password", async () => {
      const res = await signInWithPassword(email.trim(), password);
      if (needsSecondFactor(res)) {
        setPassword("");
        setMfaToken(res.mfaToken);
      } else finish(res);
    });
  };

  const microsoftReady = !!config?.microsoftEnabled && !!config.microsoft;

  if (configError) {
    return (
      <Frame>
        <SignInCard productName={tenant.productName} tagline={tenant.tagline} microsoft={false} dividerLabel={null} error={`Sign-in is unavailable: ${configError}`}>
          <Button onClick={() => window.location.reload()}>Try again</Button>
        </SignInCard>
      </Frame>
    );
  }
  if (!config) {
    return (
      <div className="grid min-h-screen place-items-center bg-bg">
        <Spinner size="large" label="Loading sign-in options" />
      </div>
    );
  }

  if (mfaToken) {
    return (
      <SecondFactor
        mfaToken={mfaToken}
        onSignedIn={finish}
        onCancel={() => {
          setMfaToken(null);
          setError(null);
        }}
      />
    );
  }

  return (
    <Frame>
      <SignInCard
        productName={tenant.productName}
        tagline={tenant.tagline}
        microsoft={microsoftReady}
        onMicrosoftSignIn={microsoftReady ? () => void run("microsoft", async () => finish(await signInWithMicrosoftToken(await acquireMicrosoftIdToken(config.microsoft!)))) : undefined}
        loading={busy === "microsoft"}
        dividerLabel={microsoftReady && config.localEnabled ? "or sign in with email" : null}
        error={error ?? undefined}
        footer={<span className="text-sm text-fg-subtle">{appConfig.envLabel} environment</span>}
      >
        <div className="flex flex-col gap-6">
          {!microsoftReady && !config.localEnabled && <Alert tone="warning">No sign-in method is enabled for this environment. Contact your administrator.</Alert>}
          {config.localEnabled && (
            <Form onSubmit={onPassword} spacing="small">
              <Field label="Email" required>
                <Input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
              </Field>
              <Field label="Password" required>
                <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </Field>
              <Button type="submit" fullWidth loading={busy === "password"}>
                Sign in
              </Button>
              <div className="text-center text-sm">
                <TextLink as={Link} href="/forgot-password">
                  Forgot password?
                </TextLink>
              </div>
            </Form>
          )}
        </div>
      </SignInCard>
    </Frame>
  );
}

/** Second step of a password sign-in: an authenticator code, or one of the account's recovery codes. */
function SecondFactor({ mfaToken, onSignedIn, onCancel }: { mfaToken: string; onSignedIn: (res: SessionResponse) => void; onCancel: () => void }) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const verify = async (value: string) => {
    if (!value.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSignedIn(await verifySecondFactor(mfaToken, value.trim()));
    } catch {
      // One generic message: never reveal whether the code, the token or the account was the problem.
      setError("That code could not be verified. Check it and try again, or start the sign-in again.");
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Band theme="light" spacing="large" className="min-h-screen" background="radial">
      <AuthCard
        logo={<Logo />}
        icon={<ShieldCheck className="size-6" />}
        title="Two-factor authentication"
        description={useRecovery ? "Enter one of the recovery codes you saved when you set up two-factor authentication. Each code works once." : "Enter the 6-digit code from your authenticator app."}
      >
        <Form
          onSubmit={(e) => {
            e.preventDefault();
            void verify(code);
          }}
          spacing="small"
        >
          {error && <Alert tone="danger">{error}</Alert>}
          {useRecovery ? (
            <Field label="Recovery code" required>
              <Input autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} />
            </Field>
          ) : (
            <CodeInput value={code} onChange={setCode} onComplete={(v) => void verify(v)} invalid={!!error} disabled={busy} label="Authenticator code" autoFocus />
          )}
          <Button type="submit" fullWidth loading={busy} disabled={!code.trim()}>
            Verify
          </Button>
          <div className="flex flex-wrap justify-between gap-2 text-sm">
            <button
              type="button"
              className="font-semibold text-accent hover:underline"
              onClick={() => {
                setUseRecovery(!useRecovery);
                setCode("");
                setError(null);
              }}
            >
              {useRecovery ? "Use an authenticator code" : "Use a recovery code"}
            </button>
            <button type="button" className="font-semibold text-fg-muted hover:underline" onClick={onCancel}>
              Back to sign in
            </button>
          </div>
        </Form>
      </AuthCard>
    </Band>
  );
}

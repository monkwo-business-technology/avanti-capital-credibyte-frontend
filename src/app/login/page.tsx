"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Alert, Band, Button, Field, Form, Input, PasswordInput, RolePicker, SignInCard, Spinner, type RoleOption } from "@credigit/web-ui";

import { roleIcons } from "@/components/app-frame";
import tenant from "@/config/tenant.json";
import { acquireMicrosoftIdToken, getAuthConfig, getPersonas, signInAsDemoPersona, signInWithMicrosoftToken, signInWithPassword, type AuthConfig, type SignInResponse } from "@/lib/api/auth";
import { isApiMode } from "@/lib/api/session";
import { appConfig } from "@/lib/app-config";
import { setSessionUser, useDb, useIsClient, useNavLayout } from "@/lib/store/hooks";

const adminGroup = new Set(["role_sysadmin", "role_admin", "role_aud"]);
const personaGroup = (roleId: string) => (adminGroup.has(roleId) ? "Administration & oversight" : "Lending operations");

function useQuery() {
  const [q] = useState(() => new URLSearchParams(typeof window === "undefined" ? "" : window.location.search));
  return q;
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
  return isApiMode ? <ApiLogin /> : <MockLogin />;
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <Band theme="light" spacing="large" className="min-h-screen" background="radial" containerSize="medium">
      <div className="mx-auto max-w-2xl">{children}</div>
    </Band>
  );
}

// -- API mode: email + password and Microsoft SSO -------------------------------------------------------

function ApiLogin() {
  const router = useRouter();
  const query = useQuery();
  const [, setNavLayout] = useNavLayout();
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [configError, setConfigError] = useState<string | null>(null);
  const [personas, setPersonas] = useState<RoleOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"password" | "microsoft" | "demo" | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  useEffect(() => {
    const layout = query.get("layout");
    if (layout === "top" || layout === "side") setNavLayout(layout);
    getAuthConfig()
      .then((c) => {
        setConfig(c);
        // Demo deep link (/login?as=<userId>&next=<path>) when the server allows demo personas.
        const as = query.get("as");
        if (c.demoPersonas && as) {
          signInAsDemoPersona(as)
            .then((res) => router.replace(res.mustChangePassword ? "/change-password" : (query.get("next") ?? "/")))
            .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
        }
        if (c.demoPersonas) {
          getPersonas()
            .then((list) => setPersonas(list.map((u) => ({ id: u.id, title: u.name, description: u.roleName, icon: roleIcons[u.roleId], group: personaGroup(u.roleId) }))))
            .catch(() => setPersonas([]));
        }
      })
      .catch((e: unknown) => setConfigError(e instanceof Error ? e.message : String(e)));
  }, [query, setNavLayout, router]);

  const finish = (res: SignInResponse) => {
    const next = query.get("next") ?? "/";
    router.replace(res.mustChangePassword ? `/change-password?next=${encodeURIComponent(next)}` : next);
  };

  const attempt = async (kind: NonNullable<typeof busy>, fn: () => Promise<SignInResponse>) => {
    setBusy(kind);
    setError(null);
    try {
      finish(await fn());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const onPassword = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    void attempt("password", () => signInWithPassword(email.trim(), password));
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

  return (
    <Frame>
      <SignInCard
        productName={tenant.productName}
        tagline={tenant.tagline}
        microsoft={microsoftReady}
        onMicrosoftSignIn={microsoftReady ? () => void attempt("microsoft", async () => signInWithMicrosoftToken(await acquireMicrosoftIdToken(config.microsoft!))) : undefined}
        loading={busy === "microsoft"}
        dividerLabel={microsoftReady && config.localEnabled ? "or sign in with email" : null}
        error={error ?? undefined}
        footer={<span className="text-sm text-fg-subtle">{appConfig.envLabel} environment</span>}
      >
        <div className="flex flex-col gap-6">
          {!microsoftReady && <p className="text-sm text-fg-muted">Microsoft sign-in is not enabled for this environment.</p>}
          {config.localEnabled ? (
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
            </Form>
          ) : (
            <Alert tone="info">Email and password sign-in is disabled. Use Microsoft sign-in.</Alert>
          )}
          {config.demoPersonas && personas.length > 0 && (
            <div className="flex flex-col gap-3">
              <p className="text-sm font-semibold text-fg">Demo access</p>
              <RolePicker roles={personas} groupOrder={["Lending operations", "Administration & oversight"]} onSelect={(r) => void attempt("demo", () => signInAsDemoPersona(r.id))} />
            </div>
          )}
        </div>
      </SignInCard>
    </Frame>
  );
}

// -- Mock mode: demo persona picker ------------------------------------------------------------------------

function MockLogin() {
  const db = useDb();
  const router = useRouter();
  const query = useQuery();
  const [, setNavLayout] = useNavLayout();
  // Demo deep link: /login?as=<userId>&next=<path>&layout=top|side signs in as that persona.
  useEffect(() => {
    const layout = query.get("layout");
    if (layout === "top" || layout === "side") setNavLayout(layout);
    const as = query.get("as");
    if (as && db.users.some((u) => u.id === as)) {
      setSessionUser(as);
      router.replace(query.get("next") ?? "/");
    }
  }, [db.users, router, setNavLayout, query]);

  const options = db.users
    .filter((u) => u.status === "ACTIVE")
    .map((u) => ({ id: u.id, title: u.name, description: db.roles.find((r) => r.id === u.roleId)?.name, icon: roleIcons[u.roleId], group: personaGroup(u.roleId) }));

  return (
    <Frame>
      <SignInCard
        productName={tenant.productName}
        tagline={tenant.tagline}
        microsoft={false}
        dividerLabel={null}
        footer={<span className="text-sm text-fg-subtle">{appConfig.envLabel} environment · demo access — choose a persona to sign in</span>}
      >
        <RolePicker
          roles={options}
          groupOrder={["Lending operations", "Administration & oversight"]}
          onSelect={(r) => {
            setSessionUser(r.id);
            router.push(query.get("next") ?? "/");
          }}
        />
      </SignInCard>
    </Frame>
  );
}

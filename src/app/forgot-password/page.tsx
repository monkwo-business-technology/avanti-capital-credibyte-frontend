"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Mail } from "lucide-react";
import { Alert, AuthCard, Band, Button, Field, Form, Input, Logo } from "@credigit/web-ui";

import { requestPasswordReset } from "@/lib/api/auth";

/** Requests a password reset link. The answer is the same whether or not the address has an account. */
export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setSent((await requestPasswordReset(email.trim())).message);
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
        icon={<Mail className="size-6" />}
        title="Forgot your password?"
        description="Enter the email address of your account. If it can be reset, we will email you a link to choose a new password."
        back={{ label: "Back to sign in", href: "/login" }}
        linkComponent={Link}
      >
        {sent ? (
          <Alert tone="success">{sent}</Alert>
        ) : (
          <Form onSubmit={submit} spacing="small">
            {error && <Alert tone="danger">{error}</Alert>}
            <Field label="Email" required>
              <Input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <Button type="submit" fullWidth loading={busy} disabled={!email.trim()}>
              Send reset link
            </Button>
          </Form>
        )}
      </AuthCard>
    </Band>
  );
}

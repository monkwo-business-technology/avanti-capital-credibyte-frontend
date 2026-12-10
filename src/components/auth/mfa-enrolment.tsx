"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { Alert, Button, Checkbox, CodeInput, CopyToClipboard, Form, QrCode, Spinner } from "@credigit/web-ui";

import { enableMfa, startMfaSetup } from "@/lib/api/auth";

/**
 * Authenticator enrolment: scan the QR code (or type the secret), confirm with a code, then save the recovery codes.
 * `onDone` runs after the user confirms they saved the codes.
 */
export function MfaEnrolment({ onDone, doneLabel = "Continue" }: { onDone: () => void; doneLabel?: string }) {
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  useEffect(() => {
    startMfaSetup()
      .then(setSetup)
      .catch((e: unknown) => setLoadError(e instanceof Error ? e.message : String(e)));
  }, []);

  const confirm = async (value: string) => {
    if (value.length < 6 || busy) return;
    setBusy(true);
    setError(null);
    try {
      setRecoveryCodes((await enableMfa(value)).recoveryCodes);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setCode("");
    } finally {
      setBusy(false);
    }
  };

  if (recoveryCodes) return <RecoveryCodes codes={recoveryCodes} onDone={onDone} doneLabel={doneLabel} />;
  if (loadError) return <Alert tone="danger">{loadError}</Alert>;
  if (!setup) {
    return (
      <div className="grid place-items-center py-6">
        <Spinner label="Preparing two-factor setup" />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <ol className="list-decimal space-y-1 pl-5 text-sm text-fg-muted">
        <li>Open an authenticator app (for example Microsoft Authenticator or Google Authenticator).</li>
        <li>Scan the QR code, or enter the setup key by hand.</li>
        <li>Enter the 6-digit code the app shows.</li>
      </ol>
      <div className="flex justify-center">
        <QrCode value={setup.otpauthUrl} label="QR code to add this account to an authenticator app" size={192} />
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <code className="rounded-md bg-surface-sunken px-2 py-1 font-mono text-sm break-all text-fg">{setup.secret}</code>
        <CopyToClipboard value={setup.secret} label="Copy key" />
      </div>
      <Form
        onSubmit={(e) => {
          e.preventDefault();
          void confirm(code);
        }}
        spacing="small"
      >
        {error && <Alert tone="danger">{error}</Alert>}
        <CodeInput value={code} onChange={setCode} onComplete={(v) => void confirm(v)} invalid={!!error} disabled={busy} label="Authenticator code" autoFocus />
        <Button type="submit" fullWidth loading={busy} disabled={code.length < 6}>
          Turn on two-factor authentication
        </Button>
      </Form>
    </div>
  );
}

/** Shows recovery codes once, with copy and download; the user must confirm they saved them. */
export function RecoveryCodes({ codes, onDone, doneLabel = "Continue" }: { codes: string[]; onDone: () => void; doneLabel?: string }) {
  const [saved, setSaved] = useState(false);
  const text = codes.join("\n");
  const download = () => {
    const url = URL.createObjectURL(new Blob([`${text}\n`], { type: "text/plain" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = "recovery-codes.txt";
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <div className="flex flex-col gap-4">
      <Alert tone="warning">Save these recovery codes somewhere safe. Each one signs you in once if you lose your authenticator. They will not be shown again.</Alert>
      <ul className="grid grid-cols-2 gap-2 rounded-lg border border-line bg-surface-sunken p-4 font-mono text-sm text-fg">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <CopyToClipboard value={text} label="Copy codes" />
        <Button variant="tertiary" size="small" iconBefore={<Download className="size-4" />} onClick={download}>
          Download
        </Button>
      </div>
      <Checkbox label="I have saved my recovery codes" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
      <Button fullWidth disabled={!saved} onClick={onDone}>
        {doneLabel}
      </Button>
    </div>
  );
}
